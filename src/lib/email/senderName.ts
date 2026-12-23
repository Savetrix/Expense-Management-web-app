// The sender's name for "<name> sent you…" emails, read from the backend's member
// list with the caller's own token. Shared by the invoice and bank list emails.
import { SAVETRIX_API_BASE_URL } from "@/lib/bankFeeds/config";

type MemberUser = { _id?: string; firstName?: string; lastName?: string; email?: string };

// The sender's name as the backend has it (the company's member list), never
// from the browser: the email says "<name> sent you", so a typed name could
// impersonate anyone. null when the list can't be read.
export async function senderNameOf(accessToken: string, qbConnectionId: string, userId: string): Promise<string | null> {
  try {
    const res = await fetch(`${SAVETRIX_API_BASE_URL}/qb-connections/${encodeURIComponent(qbConnectionId)}/members`, {
      headers: { Authorization: `Bearer ${accessToken}`, "X-QB-Id": qbConnectionId, Accept: "application/json" },
      signal: AbortSignal.timeout(8_000),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const data = ((await res.json().catch(() => null)) as { data?: { owner?: { userId?: MemberUser }; members?: { userId?: MemberUser }[] } } | null)?.data;
    const user = [data?.owner, ...(data?.members ?? [])].map((m) => m?.userId).find((u) => u && typeof u === "object" && u._id === userId);
    const name = [user?.firstName, user?.lastName].filter(Boolean).join(" ").trim() || user?.email?.trim();
    return name ? name.slice(0, 80) : null;
  } catch {
    return null;
  }
}
