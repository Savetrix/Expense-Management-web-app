// The example questions under the Dashboard chat box (30 Nov, chat brief).
// People don't know what the chat can do, so each visit shows a different
// three: one that fits what is waiting now, two picked from everything the
// chat can really do, plus "What can you do?". Every entry here must work
// when clicked — each one maps to a chat tool (src/lib/chatbot/tools.ts).
// No timer: chips that move while someone reaches for one cause wrong clicks.
import {
  AlertTriangle,
  BookOpen,
  CalendarClock,
  CreditCard,
  FileText,
  Landmark,
  ListChecks,
  type LucideIcon,
  Receipt,
  Sparkles,
  Store,
  TrendingUp,
  UserCircle,
  UserPlus,
  Users,
  Wallet,
} from "lucide-react";

import type { PendingCard, PendingKey } from "@/lib/dashboard/cards";

export interface Suggestion {
  text: string;
  icon: LucideIcon;
}

/** Everything the chat can do today, as questions a person would ask. */
export const SUGGESTIONS: Suggestion[] = [
  { text: "What's pending today?", icon: ListChecks },
  { text: "How much did I spend this month?", icon: Wallet },
  { text: "Who did I spend the most with this month?", icon: TrendingUp },
  { text: "Show invoices that failed to post", icon: AlertTriangle },
  { text: "Add a team member", icon: UserPlus },
  { text: "Who is on my team?", icon: Users },
  { text: "Add a new vendor", icon: Store },
  { text: "Which vendors are inactive?", icon: Store },
  { text: "Show my GL accounts", icon: BookOpen },
  { text: "Which plan am I on?", icon: CreditCard },
  { text: "What's my role on this company?", icon: UserCircle },
  { text: "Show my bank lines to post", icon: Landmark },
  { text: "Show my prepayment schedules", icon: CalendarClock },
];

export const WHAT_CAN_YOU_DO: Suggestion = { text: "What can you do?", icon: Sparkles };

/** One question about the most important thing waiting now. */
const FOR_WAITING: Record<PendingKey, (n: number) => Suggestion> = {
  invoices: (n) => ({ text: n === 1 ? "Which invoice needs my review?" : `Which ${n} invoices need my review?`, icon: FileText }),
  bank: () => ({ text: "Which bank lines are waiting to be posted?", icon: Landmark }),
  reimbursements: () => ({ text: "Which reimbursements need my approval?", icon: Receipt }),
  monthEnd: () => ({ text: "Which prepayments need review?", icon: CalendarClock }),
};

/** A fresh random order of the general questions, made once per visit. */
export function shuffled<T>(items: T[], random: () => number = Math.random): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * The three questions for this visit: one about what is waiting (the first
 * row with work), then the visit's shuffled general ones, never twice the
 * same. Before the waiting work has loaded, the first is "What's pending today?".
 */
export function pickSuggestions(order: Suggestion[], waiting: PendingCard[] | null, count = 3): Suggestion[] {
  const first = waiting?.find((c) => c.count !== null && c.count > 0);
  const lead = first ? FOR_WAITING[first.key](first.count as number) : SUGGESTIONS[0];
  return [lead, ...order.filter((s) => s.text !== lead.text && s.text !== SUGGESTIONS[0].text)].slice(0, count);
}
