import { AnimatePresence, motion } from 'framer-motion';
import { Mic } from 'lucide-react';

const Commentary = ({ line }: { line: string }) => {
  if (!line) return null;
  return (
    <div className="flex min-h-[52px] items-center gap-3 overflow-hidden rounded-2xl border-2 border-ink bg-gold px-3 py-2 shadow-pop-sm">
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full border-2 border-ink bg-card">
        <Mic className="h-4 w-4 text-ink" strokeWidth={2.5} />
      </span>
      <div className="relative min-w-0 flex-1">
        <AnimatePresence mode="wait" initial={false}>
          <motion.p
            key={line}
            initial={{ y: 14, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: -14, opacity: 0 }}
            transition={{ duration: 0.25, ease: [0.4, 0, 0.2, 1] }}
            className="text-[15px] font-bold leading-snug text-gold-foreground"
          >
            {line}
          </motion.p>
        </AnimatePresence>
      </div>
    </div>
  );
};

export default Commentary;
