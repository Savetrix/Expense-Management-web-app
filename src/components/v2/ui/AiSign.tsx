import { Sparkles } from "lucide-react";

/** The small sign on a box ScanTrix filled in; hover shows why. The parent must be `relative`. */
export function AiSign({ reason }: { reason: string }) {
  return (
    <span
      title={reason}
      aria-label={`Filled in by ScanTrix: ${reason}`}
      className="absolute -right-1 -top-2 z-10 inline-flex items-center gap-0.5 rounded-full bg-accent px-1 text-[10px] font-bold leading-4 text-white"
    >
      <Sparkles size={9} strokeWidth={2.5} />
      AI
    </span>
  );
}
