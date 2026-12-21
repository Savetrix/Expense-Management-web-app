import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

/**
 * A Dashboard section's heading (19 Dec, Saurabh: "attention grabbing"): a
 * brand-green icon tile marks where each section starts, and an optional
 * count badge says how much is waiting. `live` adds a soft pulse to the badge
 * for work that needs someone; it stays still for people who reduce motion.
 */
export function SectionHeading({ id, icon: Icon, children, count, live = false }: { id: string; icon: LucideIcon; children: ReactNode; count?: string | null; live?: boolean }) {
  return (
    <h2 id={id} className="flex items-center gap-[var(--space-sm)] text-body font-semibold text-content-primary">
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-accent-bg text-accent-text-on-bg" aria-hidden>
        <Icon size={16} strokeWidth={2.25} />
      </span>
      {children}
      {count && (
        <span className="inline-flex items-center gap-[6px] rounded-pill bg-accent-bg px-[var(--space-sm)] py-[2px] text-body-sm font-semibold tabular-nums text-accent-text-on-bg">
          {live && (
            <span className="relative flex h-2 w-2" aria-hidden>
              <span className="absolute inline-flex h-full w-full rounded-full bg-accent opacity-70 motion-safe:animate-ping" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-accent" />
            </span>
          )}
          {count}
        </span>
      )}
    </h2>
  );
}
