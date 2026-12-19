"use client";

import { useEffect, useState } from "react";

import { authFetch } from "@/lib/authFetch";
import { useAppSelector } from "@/store/hooks";

// One answer per company per page load: the Dashboard, the Invoices screen
// and the header all ask, so it is fetched once and shared.
const answers = new Map<string, Promise<boolean>>();

function switchFor(qbConnectionId: string): Promise<boolean> {
  let answer = answers.get(qbConnectionId);
  if (!answer) {
    answer = authFetch("/api/dashboard/summary?part=switch", { headers: { "X-QB-Id": qbConnectionId } })
      .then(async (res) => {
        if (!res.ok) throw new Error(`switch ${res.status}`);
        return ((await res.json()) as { enabled?: unknown }).enabled === true;
      })
      // Unknown = the screens people have today; asked again on the next screen, not kept for the whole visit.
      .catch(() => {
        answers.delete(qbConnectionId);
        return false;
      });
    answers.set(qbConnectionId, answer);
  }
  return answer;
}

/**
 * Whether the active company has the new Dashboard and Invoices top row
 * (per-company switch "newDashboard", off by default). null while loading.
 */
export function useNewDashboard(): boolean | null {
  const qbConnectionId = useAppSelector((state) => state.quickBooks.qbConnectionId);
  const [answer, setAnswer] = useState<{ id: string; on: boolean } | null>(null);
  useEffect(() => {
    if (!qbConnectionId) return;
    let live = true;
    void switchFor(qbConnectionId).then((on) => {
      if (live) setAnswer({ id: qbConnectionId, on });
    });
    return () => {
      live = false;
    };
  }, [qbConnectionId]);
  if (!qbConnectionId) return false;
  return answer?.id === qbConnectionId ? answer.on : null;
}
