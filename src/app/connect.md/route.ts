// GET /connect.md — the agent setup as a page an AI agent can fetch and follow
// (like vercel.com/get-started.md). Same text as "Copy for your AI agent"
// (src/lib/agentSetup.ts), so the two never disagree.
import { connectPlaybook } from "@/lib/agentSetup";

export const dynamic = "force-static";

export function GET() {
  return new Response(connectPlaybook(), { headers: { "Content-Type": "text/markdown; charset=utf-8", "Cache-Control": "public, max-age=3600" } });
}
