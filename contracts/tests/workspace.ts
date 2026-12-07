import { LiteSVM, FailedTransactionMetadata } from "litesvm";
import * as anchor from "@coral-xyz/anchor";
import BN from "bn.js";
import { expect } from "chai";
import {
  AccountRole,
  address,
  generateKeyPairSigner,
  getAddressCodec,
  getProgramDerivedAddress,
  lamports,
  createTransactionMessage,
  setTransactionMessageFeePayerSigner,
  appendTransactionMessageInstruction,
  signTransactionMessageWithSigners,
} from "@solana/kit";
import type { Address } from "@solana/kit";
import fs from "fs";
import path from "path";

const SOL = 1_000_000_000n;
const USDC = 1_000_000n;
const RESOLVER_ADDR = address("BJfqSqKPC4D5Eq8zFudWZD6TTtATMd8jvPH7eG5PV2G2");
const TOKEN_PROGRAM = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const SYSTEM_PROGRAM = address("11111111111111111111111111111111");

describe("chart_derby", () => {
  const idl = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), "target/idl/workspace.json"), "utf8")
  );
  const coder = new anchor.BorshCoder(idl);
  const programAddress = address(idl.address);
  const codec = getAddressCodec();
  const enc = new TextEncoder();

  let svm: LiteSVM;
  let mint: Address;
  let otherMint: Address;
  let resolver: any;
  let nextRaceId = 1000n;

  // ---------- helpers ----------
  async function buildTx(ix: any, feePayer: any) {
    const msg = appendTransactionMessageInstruction(
      ix,
      setTransactionMessageFeePayerSigner(feePayer, createTransactionMessage({ version: 0 }))
    );
    const withLifetime = svm.setTransactionMessageLifetimeUsingLatestBlockhash(msg);
    return signTransactionMessageWithSigners(withLifetime, { abortSignal: undefined });
  }

  async function sendIx(ix: any, feePayer: any) {
    const tx = await buildTx(ix, feePayer);
    const res = svm.sendTransaction(tx);
    if (res instanceof FailedTransactionMetadata) {
      throw new Error(res.meta().prettyLogs());
    }
    svm.expireBlockhash();
    return res;
  }

  async function expectFailure(ix: any, feePayer: any, includes: string) {
    const tx = await buildTx(ix, feePayer);
    const res = svm.simulateTransaction(tx);
    expect(res).to.be.instanceOf(FailedTransactionMetadata);
    const logText = (res as FailedTransactionMetadata).meta().logs().join("\n");
    expect(logText).to.include(includes);
    svm.expireBlockhash();
  }

  function fetchAccount<T = any>(name: string, addr: Address): T {
    const acc: any = svm.getAccount(addr);
    if (!acc || ("exists" in acc && !acc.exists)) {
      throw new Error(`Missing account ${name} at ${addr}`);
    }
    return coder.accounts.decode(name, Buffer.from(acc.data)) as T;
  }

  function toAddressString(value: any): string {
    if (typeof value === "string") return value;
    if (value instanceof Uint8Array) return codec.decode(value);
    if (value && typeof value.toBase58 === "function") return value.toBase58();
    throw new Error("Unable to decode address");
  }

  function accountExists(addr: Address): boolean {
    const acc: any = svm.getAccount(addr);
    return !!acc && (!("exists" in acc) || acc.exists);
  }

  function setClockTo(ts: bigint) {
    const clock = svm.getClock();
    clock.unixTimestamp = ts;
    svm.setClock(clock);
  }

  function now(): bigint {
    return svm.getClock().unixTimestamp;
  }

  function mintBytes(): Uint8Array {
    const b = Buffer.alloc(82);
    b.writeUInt32LE(0, 0);
    b.writeBigUInt64LE(0n, 36);
    b.writeUInt8(6, 44);
    b.writeUInt8(1, 45);
    return b;
  }

  function tokenAccountBytes(mintAddr: Address, owner: Address, amount: bigint): Uint8Array {
    const b = Buffer.alloc(165);
    Buffer.from(codec.encode(mintAddr)).copy(b, 0);
    Buffer.from(codec.encode(owner)).copy(b, 32);
    b.writeBigUInt64LE(amount, 64);
    b.writeUInt8(1, 108);
    return b;
  }

  function putAccount(addr: Address, data: Uint8Array, owner: Address, lamportsAmt: bigint) {
    svm.setAccount({
      address: addr,
      data,
      executable: false,
      lamports: lamports(lamportsAmt),
      programAddress: owner,
      space: BigInt(data.length),
    } as any);
  }

  async function newTokenAccount(mintAddr: Address, owner: Address, amount: bigint) {
    const kp = await generateKeyPairSigner();
    putAccount(kp.address, tokenAccountBytes(mintAddr, owner, amount), TOKEN_PROGRAM, 2_039_280n);
    return kp.address;
  }

  function tokenBalance(addr: Address): bigint {
    const acc: any = svm.getAccount(addr);
    return Buffer.from(acc.data).readBigUInt64LE(64);
  }

  async function newBettor(balance: bigint = 1000n * USDC, mintAddr?: Address) {
    const signer = await generateKeyPairSigner();
    svm.airdrop(signer.address, lamports(10n * SOL));
    const token = await newTokenAccount(mintAddr ?? mint, signer.address, balance);
    return { signer, token };
  }

  async function racePda(raceId: bigint): Promise<Address> {
    const [pda] = await getProgramDerivedAddress({
      programAddress,
      seeds: [enc.encode("race"), new BN(raceId.toString()).toArrayLike(Buffer, "le", 8)],
    });
    return pda;
  }

  async function vaultPda(race: Address): Promise<Address> {
    const [pda] = await getProgramDerivedAddress({
      programAddress,
      seeds: [enc.encode("vault"), codec.encode(race)],
    });
    return pda;
  }

  async function betPda(race: Address, bettor: Address, horse: number): Promise<Address> {
    const [pda] = await getProgramDerivedAddress({
      programAddress,
      seeds: [
        enc.encode("bet"),
        codec.encode(race),
        codec.encode(bettor),
        new Uint8Array([horse]),
      ],
    });
    return pda;
  }

  const bn = (v: bigint | number) => new BN(v.toString());

  function createRaceIx(
    race: Address,
    vault: Address,
    mintAddr: Address,
    signer: any,
    raceId: bigint,
    horseCount: number,
    lockTs: bigint,
    endTs: bigint
  ) {
    return {
      programAddress,
      accounts: [
        { address: race, role: AccountRole.WRITABLE },
        { address: vault, role: AccountRole.WRITABLE },
        { address: mintAddr, role: AccountRole.READONLY },
        { address: signer.address, role: AccountRole.WRITABLE_SIGNER, signer },
        { address: TOKEN_PROGRAM, role: AccountRole.READONLY },
        { address: SYSTEM_PROGRAM, role: AccountRole.READONLY },
      ],
      data: coder.instruction.encode("create_race", {
        race_id: bn(raceId),
        horse_count: horseCount,
        lock_ts: bn(lockTs),
        end_ts: bn(endTs),
      }),
    };
  }

  async function betIx(
    bettor: any,
    token: Address,
    raceId: bigint,
    horse: number,
    amount: bigint
  ) {
    const race = await racePda(raceId);
    const vault = await vaultPda(race);
    const bet = await betPda(race, bettor.address, horse);
    return {
      programAddress,
      accounts: [
        { address: race, role: AccountRole.WRITABLE },
        { address: vault, role: AccountRole.WRITABLE },
        { address: bet, role: AccountRole.WRITABLE },
        { address: token, role: AccountRole.WRITABLE },
        { address: bettor.address, role: AccountRole.WRITABLE_SIGNER, signer: bettor },
        { address: TOKEN_PROGRAM, role: AccountRole.READONLY },
        { address: SYSTEM_PROGRAM, role: AccountRole.READONLY },
      ],
      data: coder.instruction.encode("place_bet", {
        race_id: bn(raceId),
        horse_index: horse,
        amount: bn(amount),
      }),
    };
  }

  async function settleIx(
    signer: any,
    raceId: bigint,
    winner: number,
    tiedMask: number,
    startPrices: number[] = [1, 2, 3, 4, 5],
    endPrices: number[] = [5, 4, 3, 2, 1]
  ) {
    const race = await racePda(raceId);
    return {
      programAddress,
      accounts: [
        { address: race, role: AccountRole.WRITABLE },
        { address: signer.address, role: AccountRole.READONLY_SIGNER, signer },
      ],
      data: coder.instruction.encode("settle_race", {
        race_id: bn(raceId),
        winner_index: winner,
        tied_mask: tiedMask,
        start_prices: startPrices.map(bn),
        end_prices: endPrices.map(bn),
      }),
    };
  }

  async function cancelIx(signer: any, raceId: bigint) {
    const race = await racePda(raceId);
    return {
      programAddress,
      accounts: [
        { address: race, role: AccountRole.WRITABLE },
        { address: signer.address, role: AccountRole.READONLY_SIGNER, signer },
      ],
      data: coder.instruction.encode("cancel_race", { race_id: bn(raceId) }),
    };
  }

  async function claimIx(
    bettor: any,
    token: Address,
    raceId: bigint,
    horse: number,
    betOwner?: Address
  ) {
    const race = await racePda(raceId);
    const vault = await vaultPda(race);
    const bet = await betPda(race, betOwner ?? bettor.address, horse);
    return {
      programAddress,
      accounts: [
        { address: race, role: AccountRole.READONLY },
        { address: vault, role: AccountRole.WRITABLE },
        { address: bet, role: AccountRole.WRITABLE },
        { address: token, role: AccountRole.WRITABLE },
        { address: bettor.address, role: AccountRole.READONLY_SIGNER, signer: bettor },
        { address: TOKEN_PROGRAM, role: AccountRole.READONLY },
      ],
      data: coder.instruction.encode("claim", {
        race_id: bn(raceId),
        horse_index: horse,
      }),
    };
  }

  async function openRace(horseCount = 3) {
    const raceId = nextRaceId++;
    const race = await racePda(raceId);
    const vault = await vaultPda(race);
    const lockTs = now() + 3600n;
    const endTs = now() + 7200n;
    await sendIx(
      createRaceIx(race, vault, mint, resolver, raceId, horseCount, lockTs, endTs),
      resolver
    );
    return { raceId, race, vault, lockTs, endTs };
  }

  // ---------- setup ----------
  before(async () => {
    svm = new LiteSVM()
      .withSysvars()
      .withBuiltins()
      .withTransactionHistory(0n)
      .withLogBytesLimit(256n * 1024n);
    if (typeof (svm as any).withDefaultPrograms === "function") {
      svm = (svm as any).withDefaultPrograms();
    }
    if (typeof (svm as any).withSigverify === "function") {
      svm = (svm as any).withSigverify(false);
    }

    svm.addProgramFromFile(programAddress, "target/deploy/workspace.so");

    setClockTo(BigInt(Math.floor(Date.now() / 1000)));

    // The resolver private key is not available: sign with a placeholder signature
    // (signature verification is disabled in the test VM).
    resolver = {
      address: RESOLVER_ADDR,
      signTransactions: async (txs: readonly any[]) =>
        txs.map(() => ({ [RESOLVER_ADDR]: new Uint8Array(64) })),
    };
    svm.airdrop(RESOLVER_ADDR, lamports(1000n * SOL));

    mint = (await generateKeyPairSigner()).address;
    otherMint = (await generateKeyPairSigner()).address;
    putAccount(mint, mintBytes(), TOKEN_PROGRAM, 1_461_600n);
    putAccount(otherMint, mintBytes(), TOKEN_PROGRAM, 1_461_600n);
  });

  // ---------- initialize_config ----------
  describe("initialize_config", () => {
    it("creates the config PDA for the authority", async () => {
      const authority = await generateKeyPairSigner();
      svm.airdrop(authority.address, lamports(10n * SOL));
      const [configPda] = await getProgramDerivedAddress({
        programAddress,
        seeds: [enc.encode("config"), codec.encode(authority.address)],
      });
      const ix = {
        programAddress,
        accounts: [
          { address: configPda, role: AccountRole.WRITABLE },
          { address: authority.address, role: AccountRole.WRITABLE_SIGNER, signer: authority },
          { address: SYSTEM_PROGRAM, role: AccountRole.READONLY },
        ],
        data: coder.instruction.encode("initialize_config", {}),
      };
      await sendIx(ix, authority);

      const config: any = fetchAccount("Config", configPda);
      expect(toAddressString(config.authority)).to.equal(authority.address);
      expect(config.is_active).to.equal(true);
      expect(config.is_paused).to.equal(false);
      expect(Number(config.version)).to.equal(1);
      expect(toAddressString(config.resolver)).to.equal(RESOLVER_ADDR);
    });
  });

  // ---------- create_race ----------
  describe("create_race", () => {
    it("creates race and vault owned by the race PDA", async () => {
      const { raceId, race, vault, lockTs, endTs } = await openRace(4);
      const r: any = fetchAccount("Race", race);
      expect(r.race_id.toString()).to.equal(raceId.toString());
      expect(toAddressString(r.resolver)).to.equal(RESOLVER_ADDR);
      expect(toAddressString(r.mint)).to.equal(mint);
      expect(toAddressString(r.vault)).to.equal(vault);
      expect(Number(r.horse_count)).to.equal(4);
      expect(r.lock_ts.toString()).to.equal(lockTs.toString());
      expect(r.end_ts.toString()).to.equal(endTs.toString());
      expect(Number(r.status)).to.equal(0);
      expect(r.total_pool.toString()).to.equal("0");
      expect(r.winning_pool.toString()).to.equal("0");
      expect(Number(r.winners_mask)).to.equal(0);

      const vaultAcc: any = svm.getAccount(vault);
      const data = Buffer.from(vaultAcc.data);
      expect(codec.decode(data.subarray(0, 32))).to.equal(mint);
      expect(codec.decode(data.subarray(32, 64))).to.equal(race);
      expect(tokenBalance(vault)).to.equal(0n);
    });

    it("rejects a signer that is not the resolver", async () => {
      const raceId = nextRaceId++;
      const race = await racePda(raceId);
      const vault = await vaultPda(race);
      const imposter = await generateKeyPairSigner();
      svm.airdrop(imposter.address, lamports(10n * SOL));
      const ix = createRaceIx(race, vault, mint, imposter, raceId, 3, now() + 100n, now() + 200n);
      await expectFailure(ix, imposter, "Unauthorized");
    });

    it("rejects horse_count outside 2..=5", async () => {
      for (const count of [1, 6]) {
        const raceId = nextRaceId++;
        const race = await racePda(raceId);
        const vault = await vaultPda(race);
        const ix = createRaceIx(race, vault, mint, resolver, raceId, count, now() + 100n, now() + 200n);
        await expectFailure(ix, resolver, "InvalidHorseCount");
      }
    });

    it("rejects lock_ts that is not in the future", async () => {
      const raceId = nextRaceId++;
      const race = await racePda(raceId);
      const vault = await vaultPda(race);
      const ix = createRaceIx(race, vault, mint, resolver, raceId, 3, now() - 1n, now() + 200n);
      await expectFailure(ix, resolver, "InvalidTimes");
    });

    it("rejects lock_ts >= end_ts", async () => {
      const raceId = nextRaceId++;
      const race = await racePda(raceId);
      const vault = await vaultPda(race);
      const ix = createRaceIx(race, vault, mint, resolver, raceId, 3, now() + 200n, now() + 200n);
      await expectFailure(ix, resolver, "InvalidTimes");
    });

    it("rejects creating the same race_id twice", async () => {
      const { raceId, race, vault } = await openRace(3);
      const ix = createRaceIx(race, vault, mint, resolver, raceId, 3, now() + 100n, now() + 200n);
      await expectFailure(ix, resolver, "already in use");
    });
  });

  // ---------- place_bet ----------
  describe("place_bet", () => {
    it("moves tokens to the vault and updates pools and bet", async () => {
      const { raceId, race, vault } = await openRace(3);
      const b = await newBettor();
      await sendIx(await betIx(b.signer, b.token, raceId, 1, 10n * USDC), b.signer);

      const r: any = fetchAccount("Race", race);
      expect(r.horse_pools[1].toString()).to.equal((10n * USDC).toString());
      expect(r.horse_pools[0].toString()).to.equal("0");
      expect(r.total_pool.toString()).to.equal((10n * USDC).toString());
      expect(tokenBalance(vault)).to.equal(10n * USDC);
      expect(tokenBalance(b.token)).to.equal(990n * USDC);

      const bet: any = fetchAccount("Bet", await betPda(race, b.signer.address, 1));
      expect(toAddressString(bet.race)).to.equal(race);
      expect(toAddressString(bet.bettor)).to.equal(b.signer.address);
      expect(Number(bet.horse_index)).to.equal(1);
      expect(bet.amount.toString()).to.equal((10n * USDC).toString());
      expect(bet.claimed).to.equal(false);
    });

    it("adds to the existing bet on the same horse", async () => {
      const { raceId, race, vault } = await openRace(3);
      const b = await newBettor();
      await sendIx(await betIx(b.signer, b.token, raceId, 0, 40n * USDC), b.signer);
      await sendIx(await betIx(b.signer, b.token, raceId, 0, 35n * USDC), b.signer);

      const bet: any = fetchAccount("Bet", await betPda(race, b.signer.address, 0));
      expect(bet.amount.toString()).to.equal((75n * USDC).toString());
      const r: any = fetchAccount("Race", race);
      expect(r.horse_pools[0].toString()).to.equal((75n * USDC).toString());
      expect(r.total_pool.toString()).to.equal((75n * USDC).toString());
      expect(tokenBalance(vault)).to.equal(75n * USDC);
    });

    it("rejects a cumulative bet above 100 USDC per horse", async () => {
      const { raceId } = await openRace(3);
      const b = await newBettor();
      await sendIx(await betIx(b.signer, b.token, raceId, 2, 60n * USDC), b.signer);
      await expectFailure(
        await betIx(b.signer, b.token, raceId, 2, 41n * USDC),
        b.signer,
        "BetLimitExceeded"
      );
    });

    it("allows 100 USDC total on different horses", async () => {
      const { raceId, race } = await openRace(3);
      const b = await newBettor();
      await sendIx(await betIx(b.signer, b.token, raceId, 0, 100n * USDC), b.signer);
      await sendIx(await betIx(b.signer, b.token, raceId, 1, 100n * USDC), b.signer);
      const r: any = fetchAccount("Race", race);
      expect(r.total_pool.toString()).to.equal((200n * USDC).toString());
    });

    it("rejects amounts below 1 USDC and above 100 USDC", async () => {
      const { raceId } = await openRace(3);
      const b = await newBettor();
      await expectFailure(
        await betIx(b.signer, b.token, raceId, 0, USDC - 1n),
        b.signer,
        "InvalidAmount"
      );
      await expectFailure(
        await betIx(b.signer, b.token, raceId, 0, 100n * USDC + 1n),
        b.signer,
        "InvalidAmount"
      );
    });

    it("rejects horse_index >= horse_count", async () => {
      const { raceId } = await openRace(3);
      const b = await newBettor();
      await expectFailure(
        await betIx(b.signer, b.token, raceId, 3, 5n * USDC),
        b.signer,
        "InvalidHorseIndex"
      );
    });

    it("rejects a token account of a different mint", async () => {
      const { raceId } = await openRace(3);
      const b = await newBettor(1000n * USDC, otherMint);
      await expectFailure(
        await betIx(b.signer, b.token, raceId, 0, 5n * USDC),
        b.signer,
        "InvalidMint"
      );
    });

    it("rejects a token account owned by someone else", async () => {
      const { raceId } = await openRace(3);
      const b = await newBettor();
      const victim = await newBettor();
      await expectFailure(
        await betIx(b.signer, victim.token, raceId, 0, 5n * USDC),
        b.signer,
        "InvalidOwner"
      );
    });

    it("rejects bets at or after lock_ts", async () => {
      const { raceId, lockTs } = await openRace(3);
      const b = await newBettor();
      setClockTo(lockTs);
      await expectFailure(
        await betIx(b.signer, b.token, raceId, 0, 5n * USDC),
        b.signer,
        "BettingClosed"
      );
    });

    it("rejects bets after the race is cancelled", async () => {
      const { raceId } = await openRace(3);
      const b = await newBettor();
      await sendIx(await cancelIx(resolver, raceId), resolver);
      await expectFailure(
        await betIx(b.signer, b.token, raceId, 0, 5n * USDC),
        b.signer,
        "RaceNotOpen"
      );
    });
  });

  // ---------- settle_race ----------
  describe("settle_race", () => {
    it("rejects a non-resolver signer", async () => {
      const { raceId, endTs } = await openRace(3);
      setClockTo(endTs);
      const imposter = await generateKeyPairSigner();
      svm.airdrop(imposter.address, lamports(10n * SOL));
      await expectFailure(await settleIx(imposter, raceId, 0, 1), imposter, "Unauthorized");
    });

    it("rejects settling before end_ts", async () => {
      const { raceId } = await openRace(3);
      await expectFailure(await settleIx(resolver, raceId, 0, 1), resolver, "RaceNotEnded");
    });

    it("rejects invalid winner index and tied masks", async () => {
      const { raceId, endTs } = await openRace(3);
      setClockTo(endTs);
      await expectFailure(await settleIx(resolver, raceId, 3, 0b1000), resolver, "InvalidHorseIndex");
      await expectFailure(await settleIx(resolver, raceId, 0, 0b010), resolver, "InvalidTiedMask");
      await expectFailure(await settleIx(resolver, raceId, 0, 0b1001), resolver, "InvalidTiedMask");
    });

    it("stores prices, winners mask and winning pool", async () => {
      const { raceId, race, endTs } = await openRace(3);
      const a = await newBettor();
      const c = await newBettor();
      await sendIx(await betIx(a.signer, a.token, raceId, 0, 10n * USDC), a.signer);
      await sendIx(await betIx(c.signer, c.token, raceId, 2, 5n * USDC), c.signer);
      setClockTo(endTs);
      await sendIx(
        await settleIx(resolver, raceId, 2, 0b101, [11, 22, 33, 44, 55], [66, 77, 88, 99, 100]),
        resolver
      );

      const r: any = fetchAccount("Race", race);
      expect(Number(r.status)).to.equal(1);
      expect(Number(r.winner_index)).to.equal(2);
      expect(Number(r.winners_mask)).to.equal(0b101);
      expect(r.winning_pool.toString()).to.equal((15n * USDC).toString());
      expect(r.total_pool.toString()).to.equal((15n * USDC).toString());
      expect(r.start_prices.map((x: any) => x.toString())).to.deep.equal(["11", "22", "33", "44", "55"]);
      expect(r.end_prices.map((x: any) => x.toString())).to.deep.equal(["66", "77", "88", "99", "100"]);
    });

    it("cannot settle twice", async () => {
      const { raceId, endTs } = await openRace(3);
      setClockTo(endTs);
      await sendIx(await settleIx(resolver, raceId, 0, 1), resolver);
      await expectFailure(await settleIx(resolver, raceId, 0, 1), resolver, "RaceNotOpen");
    });
  });

  // ---------- cancel_race ----------
  describe("cancel_race", () => {
    it("rejects a non-resolver signer", async () => {
      const { raceId } = await openRace(3);
      const imposter = await generateKeyPairSigner();
      svm.airdrop(imposter.address, lamports(10n * SOL));
      await expectFailure(await cancelIx(imposter, raceId), imposter, "Unauthorized");
    });

    it("cancels an open race and blocks settle/cancel afterwards", async () => {
      const { raceId, race, endTs } = await openRace(3);
      await sendIx(await cancelIx(resolver, raceId), resolver);
      const r: any = fetchAccount("Race", race);
      expect(Number(r.status)).to.equal(2);

      setClockTo(endTs);
      await expectFailure(await settleIx(resolver, raceId, 0, 1), resolver, "RaceNotOpen");
      await expectFailure(await cancelIx(resolver, raceId), resolver, "RaceNotOpen");
    });

    it("cannot cancel a settled race", async () => {
      const { raceId, endTs } = await openRace(3);
      setClockTo(endTs);
      await sendIx(await settleIx(resolver, raceId, 0, 1), resolver);
      await expectFailure(await cancelIx(resolver, raceId), resolver, "RaceNotOpen");
    });
  });

  // ---------- claim ----------
  describe("claim", () => {
    it("rejects claims while the race is open", async () => {
      const { raceId } = await openRace(3);
      const b = await newBettor();
      await sendIx(await betIx(b.signer, b.token, raceId, 0, 5n * USDC), b.signer);
      await expectFailure(
        await claimIx(b.signer, b.token, raceId, 0),
        b.signer,
        "RaceNotFinished"
      );
    });

    it("pays tied winners proportionally and empties the vault", async () => {
      const { raceId, race, vault, endTs } = await openRace(3);
      const a = await newBettor();
      const b = await newBettor();
      const c = await newBettor();
      await sendIx(await betIx(a.signer, a.token, raceId, 0, 10n * USDC), a.signer);
      await sendIx(await betIx(b.signer, b.token, raceId, 1, 30n * USDC), b.signer);
      await sendIx(await betIx(c.signer, c.token, raceId, 2, 20n * USDC), c.signer);
      setClockTo(endTs);
      await sendIx(await settleIx(resolver, raceId, 0, 0b011), resolver);

      await sendIx(await claimIx(a.signer, a.token, raceId, 0), a.signer);
      await sendIx(await claimIx(b.signer, b.token, raceId, 1), b.signer);
      expect(tokenBalance(a.token)).to.equal(1000n * USDC - 10n * USDC + 15n * USDC);
      expect(tokenBalance(b.token)).to.equal(1000n * USDC - 30n * USDC + 45n * USDC);
      expect(tokenBalance(vault)).to.equal(0n);

      const betA: any = fetchAccount("Bet", await betPda(race, a.signer.address, 0));
      expect(betA.claimed).to.equal(true);

      await expectFailure(
        await claimIx(c.signer, c.token, raceId, 2),
        c.signer,
        "NothingToClaim"
      );
    });

    it("pays a single winner the whole pool", async () => {
      const { raceId, vault, endTs } = await openRace(2);
      const a = await newBettor();
      const b = await newBettor();
      await sendIx(await betIx(a.signer, a.token, raceId, 0, 7n * USDC), a.signer);
      await sendIx(await betIx(b.signer, b.token, raceId, 1, 13n * USDC), b.signer);
      setClockTo(endTs);
      await sendIx(await settleIx(resolver, raceId, 1, 0b10), resolver);
      await sendIx(await claimIx(b.signer, b.token, raceId, 1), b.signer);
      expect(tokenBalance(b.token)).to.equal(1000n * USDC + 7n * USDC);
      expect(tokenBalance(vault)).to.equal(0n);
    });

    it("rejects double claims", async () => {
      const { raceId, endTs } = await openRace(2);
      const a = await newBettor();
      const b = await newBettor();
      await sendIx(await betIx(a.signer, a.token, raceId, 0, 5n * USDC), a.signer);
      await sendIx(await betIx(b.signer, b.token, raceId, 1, 5n * USDC), b.signer);
      setClockTo(endTs);
      await sendIx(await settleIx(resolver, raceId, 0, 0b01), resolver);
      await sendIx(await claimIx(a.signer, a.token, raceId, 0), a.signer);
      await expectFailure(
        await claimIx(a.signer, a.token, raceId, 0),
        a.signer,
        "AlreadyClaimed"
      );
    });

    it("rounds payouts down so the vault never goes negative", async () => {
      const { raceId, vault, endTs } = await openRace(3);
      const a = await newBettor();
      const b = await newBettor();
      const c = await newBettor();
      await sendIx(await betIx(a.signer, a.token, raceId, 0, 1n * USDC), a.signer);
      await sendIx(await betIx(b.signer, b.token, raceId, 0, 2n * USDC), b.signer);
      await sendIx(await betIx(c.signer, c.token, raceId, 1, 4n * USDC), c.signer);
      setClockTo(endTs);
      await sendIx(await settleIx(resolver, raceId, 0, 0b001), resolver);
      await sendIx(await claimIx(a.signer, a.token, raceId, 0), a.signer);
      await sendIx(await claimIx(b.signer, b.token, raceId, 0), b.signer);
      // total 7_000_000 over winning 3_000_000
      expect(tokenBalance(a.token)).to.equal(1000n * USDC - 1_000_000n + 2_333_333n);
      expect(tokenBalance(b.token)).to.equal(1000n * USDC - 2_000_000n + 4_666_666n);
      expect(tokenBalance(vault)).to.equal(7_000_000n - 2_333_333n - 4_666_666n);
    });

    it("refunds everyone when nobody bet on the winners", async () => {
      const { raceId, vault, endTs } = await openRace(3);
      const a = await newBettor();
      const b = await newBettor();
      await sendIx(await betIx(a.signer, a.token, raceId, 1, 9n * USDC), a.signer);
      await sendIx(await betIx(b.signer, b.token, raceId, 2, 11n * USDC), b.signer);
      setClockTo(endTs);
      await sendIx(await settleIx(resolver, raceId, 0, 0b001), resolver);
      await sendIx(await claimIx(a.signer, a.token, raceId, 1), a.signer);
      await sendIx(await claimIx(b.signer, b.token, raceId, 2), b.signer);
      expect(tokenBalance(a.token)).to.equal(1000n * USDC);
      expect(tokenBalance(b.token)).to.equal(1000n * USDC);
      expect(tokenBalance(vault)).to.equal(0n);
    });

    it("refunds bets when the race is cancelled", async () => {
      const { raceId, race, vault } = await openRace(3);
      const a = await newBettor();
      const b = await newBettor();
      await sendIx(await betIx(a.signer, a.token, raceId, 0, 12n * USDC), a.signer);
      await sendIx(await betIx(b.signer, b.token, raceId, 2, 8n * USDC), b.signer);
      await sendIx(await cancelIx(resolver, raceId), resolver);
      await sendIx(await claimIx(a.signer, a.token, raceId, 0), a.signer);
      await sendIx(await claimIx(b.signer, b.token, raceId, 2), b.signer);
      expect(tokenBalance(a.token)).to.equal(1000n * USDC);
      expect(tokenBalance(b.token)).to.equal(1000n * USDC);
      expect(tokenBalance(vault)).to.equal(0n);
      const bet: any = fetchAccount("Bet", await betPda(race, a.signer.address, 0));
      expect(bet.claimed).to.equal(true);
    });

    it("refunds the accumulated amount of a topped-up bet", async () => {
      const { raceId, vault } = await openRace(2);
      const a = await newBettor();
      await sendIx(await betIx(a.signer, a.token, raceId, 0, 3n * USDC), a.signer);
      await sendIx(await betIx(a.signer, a.token, raceId, 0, 4n * USDC), a.signer);
      await sendIx(await cancelIx(resolver, raceId), resolver);
      await sendIx(await claimIx(a.signer, a.token, raceId, 0), a.signer);
      expect(tokenBalance(a.token)).to.equal(1000n * USDC);
      expect(tokenBalance(vault)).to.equal(0n);
    });

    it("rejects claiming another wallet's bet", async () => {
      const { raceId, endTs } = await openRace(2);
      const a = await newBettor();
      const thief = await newBettor();
      await sendIx(await betIx(a.signer, a.token, raceId, 0, 5n * USDC), a.signer);
      setClockTo(endTs);
      await sendIx(await settleIx(resolver, raceId, 0, 0b01), resolver);
      await expectFailure(
        await claimIx(thief.signer, thief.token, raceId, 0, a.signer.address),
        thief.signer,
        "ConstraintSeeds"
      );
    });

    it("rejects payout into a token account owned by someone else", async () => {
      const { raceId } = await openRace(2);
      const a = await newBettor();
      const other = await newBettor();
      await sendIx(await betIx(a.signer, a.token, raceId, 0, 5n * USDC), a.signer);
      await sendIx(await cancelIx(resolver, raceId), resolver);
      await expectFailure(
        await claimIx(a.signer, other.token, raceId, 0),
        a.signer,
        "InvalidOwner"
      );
    });

    it("rejects payout into a token account of a different mint", async () => {
      const { raceId } = await openRace(2);
      const a = await newBettor();
      const wrong = await newBettor(0n, otherMint);
      await sendIx(await betIx(a.signer, a.token, raceId, 0, 5n * USDC), a.signer);
      await sendIx(await cancelIx(resolver, raceId), resolver);
      const ix = await claimIx(a.signer, wrong.token, raceId, 0);
      (ix.accounts[3] as any).address = await newTokenAccount(otherMint, a.signer.address, 0n);
      await expectFailure(ix, a.signer, "InvalidMint");
    });
  });
});
