/**
 * CoinGecko Pro client (Analyst plan and up).
 * Base: https://pro-api.coingecko.com/api/v3, auth header: x-cg-pro-api-key.
 * The key only ever comes from the COINGECKO_API_KEY secret and is never returned.
 */
export const CG_BASE = "https://pro-api.coingecko.com/api/v3";

/** status 0 = the request never reached CoinGecko (bad key format, network, timeout). */
export class CoinGeckoError extends Error {
  constructor(public status: number, public detail: string) {
    super(status ? `CoinGecko ${status}: ${detail}` : `CoinGecko unreachable: ${detail}`);
  }
}

/**
 * Secrets pasted from a dashboard often carry a trailing newline, quotes, or the
 * header name itself. Any of those makes fetch reject the header or CoinGecko
 * reject the key, so every call fails and every race is scratched.
 */
export function cgKey(): string {
  const key = (Deno.env.get("COINGECKO_API_KEY") ?? "")
    .trim()
    .replace(/^x-cg-(pro|demo)-api-key\s*[:=]\s*/i, "")
    .replace(/^["'`]+|["'`]+$/g, "")
    .trim();
  if (!key) throw new CoinGeckoError(0, "COINGECKO_API_KEY is not configured");
  if (!/^[\x21-\x7e]+$/.test(key)) {
    throw new CoinGeckoError(0, "COINGECKO_API_KEY contains spaces or invalid characters");
  }
  return key;
}

/** Message from CoinGecko's REST ({status:{error_message}}) or on-chain ({errors:[...]}) error bodies. */
function errorMessage(body: unknown, fallback: string): string {
  const b = body as {
    status?: { error_message?: string };
    error?: string | { status?: { error_message?: string } };
    errors?: { title?: string; detail?: string }[];
  } | null;
  const msg =
    b?.status?.error_message ??
    (typeof b?.error === "string" ? b.error : b?.error?.status?.error_message) ??
    b?.errors?.[0]?.detail ??
    b?.errors?.[0]?.title;
  return (msg || fallback || "unknown error").replace(/\s+/g, " ").slice(0, 200);
}

export let cgLastError: { status: number; message: string; path: string; at: string } | null = null;

function fail(status: number, detail: string, path: string): never {
  const err = new CoinGeckoError(status, detail);
  cgLastError = { status, message: err.message, path, at: new Date().toISOString() };
  console.error(err.message, path);
  throw err;
}

export async function cgFetch(path: string) {
  const key = cgKey();
  let res: Response;
  try {
    res = await fetch(`${CG_BASE}${path}`, {
      headers: { accept: "application/json", "x-cg-pro-api-key": key },
      signal: AbortSignal.timeout(8_000),
    });
  } catch (e) {
    fail(0, (e as Error).message, path);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    let body: unknown = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
    fail(res.status, errorMessage(body, text || res.statusText), path);
  }
  cgLastError = null;
  return await res.json();
}
