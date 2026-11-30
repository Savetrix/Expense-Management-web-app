"use client";

import Image from "next/image";
import { useEffect, useRef, useState } from "react";

import { thinkingLabel } from "./chatSteps";

/** ScanTrix's face in the conversation; its ring breathes while it works. */
export function AssistantMark({ working = false }: { working?: boolean }) {
  return (
    <span className="st-ai-mark flex h-8 w-8 shrink-0" data-working={working ? "true" : undefined} aria-hidden>
      <Image src="/scantrix-icon.png" alt="" width={32} height={32} className="h-8 w-8 rounded-md" />
    </span>
  );
}

/**
 * While an answer is on its way: what ScanTrix is doing now ("Checking your
 * invoices…"), from the step the server reports, plus the seconds so far.
 */
export function ChatThinking({ step }: { step: string | null }) {
  // The clock is read only in the timer, never while drawing; the step is picked up on the next tick (≤ 300 ms).
  const [clock, setClock] = useState(() => {
    const now = Date.now();
    return { startedAt: now, now, step: null as string | null, stepAt: now };
  });
  const stepRef = useRef(step);
  useEffect(() => {
    stepRef.current = step;
  }, [step]);
  useEffect(() => {
    const timer = setInterval(() => {
      setClock((c) => {
        const now = Date.now();
        return stepRef.current !== c.step ? { ...c, now, step: stepRef.current, stepAt: now } : { ...c, now };
      });
    }, 300);
    return () => clearInterval(timer);
  }, []);

  const label = thinkingLabel({ step: clock.step, sinceStartMs: clock.now - clock.startedAt, sinceStepMs: clock.step ? clock.now - clock.stepAt : null });
  const seconds = Math.floor((clock.now - clock.startedAt) / 1000);

  return (
    <div className="st-rise flex items-center gap-[var(--space-sm)]" role="status" aria-live="polite">
      <AssistantMark working />
      <span key={label} className="st-fade">
        <span className="st-shimmer text-body">{label}…</span>
      </span>
      {seconds >= 3 && (
        <span className="text-body-sm tabular-nums text-content-primary/70" aria-hidden>
          {seconds}s
        </span>
      )}
    </div>
  );
}
