"use client";

import Image from "next/image";
import { useEffect, useState } from "react";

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
  const [startedAt] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  const [stepSeen, setStepSeen] = useState<{ step: string; at: number } | null>(null);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 400);
    return () => clearInterval(timer);
  }, []);
  if (step && stepSeen?.step !== step) setStepSeen({ step, at: Date.now() });

  const label = thinkingLabel({ step, sinceStartMs: now - startedAt, sinceStepMs: stepSeen && step ? now - stepSeen.at : null });
  const seconds = Math.floor((now - startedAt) / 1000);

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
