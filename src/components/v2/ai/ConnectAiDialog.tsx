"use client";

import { Check, Copy, ExternalLink, MessageSquare, Plug, Sparkles } from "lucide-react";
import { useState, type ReactNode } from "react";

import { BrandIcon } from "@/components/icons/BrandIcon";
import { Modal } from "@/components/v2/ui";
import { MCP_SERVER_URL, agentSetupPrompt, claudeCodeCommand, cursorInstallLink } from "@/lib/agentSetup";

import { copyText } from "./copyText";

type AppKey = "claude" | "chatgpt" | "cursor" | "claude-code" | "other";

const APPS: { key: AppKey; label: string; icon: ReactNode }[] = [
  { key: "claude", label: "Claude", icon: <BrandIcon name="claude" size={16} /> },
  { key: "chatgpt", label: "ChatGPT", icon: <MessageSquare size={16} strokeWidth={2} aria-hidden /> },
  { key: "cursor", label: "Cursor", icon: <BrandIcon name="cursor" size={16} monochrome /> },
  { key: "claude-code", label: "Claude Code", icon: <BrandIcon name="claude-code" size={16} /> },
  { key: "other", label: "Other apps", icon: <Plug size={16} strokeWidth={2} aria-hidden /> },
];

const EXAMPLES = ["What invoices are pending review?", "Show this month's spend by vendor.", "Which invoices failed to post?"];

const PRIMARY =
  "inline-flex min-h-11 cursor-pointer items-center justify-center gap-[var(--space-sm)] rounded-md bg-content-primary px-[var(--space-md)] text-body-sm font-semibold text-surface transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2";
const SECONDARY =
  "inline-flex min-h-11 cursor-pointer items-center justify-center gap-[var(--space-sm)] rounded-md border border-border bg-surface px-[var(--space-md)] text-body-sm font-semibold text-content-primary transition-colors hover:bg-surface-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent";

function Steps({ items }: { items: ReactNode[] }) {
  return (
    <ol className="flex list-decimal flex-col gap-[var(--space-xs)] pl-[var(--space-lg)] text-body-sm text-content-primary/80 marker:text-content-primary/50">
      {items.map((item, i) => (
        <li key={i}>{item}</li>
      ))}
    </ol>
  );
}

const B = ({ children }: { children: ReactNode }) => <span className="font-semibold text-content-primary">{children}</span>;

/** The "Copy for your AI agent" button: the text that lets an AI agent set up ScanTrix by itself. */
export function CopyForAgentButton({ className = "" }: { className?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        if (await copyText(agentSetupPrompt(), "Copied. Paste it into Claude, ChatGPT, Cursor or Claude Code.")) {
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        }
      }}
      className={className || SECONDARY}
    >
      {copied ? <Check size={16} strokeWidth={2.25} aria-hidden /> : <Copy size={16} strokeWidth={2} aria-hidden />}
      {copied ? "Copied" : "Copy for your AI agent"}
    </button>
  );
}

/**
 * "Use ScanTrix in your AI app" (30 Nov): connect Claude, ChatGPT, Cursor,
 * Claude Code or any MCP app to ScanTrix's MCP server in one go. The person
 * signs in on ScanTrix's own page (OAuth); no key or password is ever copied.
 */
export function ConnectAiDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [app, setApp] = useState<AppKey>("claude");

  const copyLinkAndOpen = async (href: string) => {
    await copyText(MCP_SERVER_URL, "ScanTrix link copied.");
    window.open(href, "_blank", "noopener,noreferrer");
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      widthClassName="max-w-2xl"
      ariaLabel="Use ScanTrix in your AI app"
      title={
        <span className="flex items-center gap-[var(--space-sm)]">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-accent-bg text-accent-text-on-bg">
            <Sparkles size={18} strokeWidth={2} aria-hidden />
          </span>
          <span className="text-h3 font-semibold text-content-primary">Use ScanTrix in your AI app</span>
        </span>
      }
    >
      <div className="flex flex-col gap-[var(--space-lg)]">
        <p className="text-body-sm text-content-primary/80">
          Connect once, then ask Claude, ChatGPT or Cursor about your invoices, vendors and spend. You sign in with your ScanTrix account. Your
          password is never shared with the AI app.
        </p>

        <section className="flex flex-col gap-[var(--space-sm)] rounded-lg border border-border bg-surface-alt p-[var(--space-md)]">
          <p className="text-body-sm font-semibold text-content-primary">The quick way</p>
          <p className="text-body-sm text-content-primary/80">Copy this and paste it into your AI agent. It sets itself up, or tells you the two clicks it needs.</p>
          <CopyForAgentButton className={`${PRIMARY} self-start`} />
        </section>

        <section className="flex flex-col gap-[var(--space-md)]">
          <p className="text-body-sm font-semibold text-content-primary">Or set it up yourself</p>
          <div role="tablist" aria-label="AI app" className="flex flex-wrap gap-[var(--space-xs)]">
            {APPS.map((a) => (
              <button
                key={a.key}
                type="button"
                role="tab"
                aria-selected={app === a.key}
                onClick={() => setApp(a.key)}
                className={`inline-flex min-h-11 cursor-pointer items-center gap-[var(--space-xs)] rounded-pill border px-[var(--space-md)] text-body-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                  app === a.key ? "border-content-primary bg-content-primary text-surface" : "border-border bg-surface text-content-primary hover:bg-surface-alt"
                }`}
              >
                {a.icon}
                {a.label}
              </button>
            ))}
          </div>

          <div role="tabpanel" className="flex flex-col gap-[var(--space-md)]">
            {app === "claude" && (
              <>
                <Steps
                  items={[
                    <>
                      In Claude, open <B>Settings</B> then <B>Connectors</B>.
                    </>,
                    <>
                      Choose <B>Add custom connector</B>. Name it <B>ScanTrix</B> and paste the link.
                    </>,
                    <>
                      Choose <B>Add</B>, then <B>Connect</B>, and sign in with ScanTrix.
                    </>,
                  ]}
                />
                <p className="text-body-sm text-content-primary/70">On Team and Enterprise plans, a Claude owner adds it once in Organization settings.</p>
                <button type="button" className={`${PRIMARY} self-start`} onClick={() => void copyLinkAndOpen("https://claude.ai")}>
                  Copy link and open Claude
                  <ExternalLink size={16} strokeWidth={2} aria-hidden />
                </button>
              </>
            )}
            {app === "chatgpt" && (
              <>
                <Steps
                  items={[
                    <>
                      In ChatGPT, open <B>Settings</B>, then <B>Apps &amp; Connectors</B>, then <B>Advanced settings</B>, and turn on <B>Developer mode</B>.
                    </>,
                    <>
                      Create a connector named <B>ScanTrix</B>, paste the link, and sign in with ScanTrix.
                    </>,
                    <>
                      In a new chat, open <B>+</B>, choose <B>Developer mode</B>, and turn on ScanTrix.
                    </>,
                  ]}
                />
                <p className="text-body-sm text-content-primary/70">Developer mode needs a paid ChatGPT plan. In a company workspace, an admin turns it on first.</p>
                <button type="button" className={`${PRIMARY} self-start`} onClick={() => void copyLinkAndOpen("https://chatgpt.com")}>
                  Copy link and open ChatGPT
                  <ExternalLink size={16} strokeWidth={2} aria-hidden />
                </button>
              </>
            )}
            {app === "cursor" && (
              <>
                <Steps
                  items={[
                    <>
                      Choose <B>Add to Cursor</B>. Cursor opens and shows ScanTrix.
                    </>,
                    <>
                      Choose <B>Install</B>, then sign in with ScanTrix when Cursor asks.
                    </>,
                  ]}
                />
                <a href={cursorInstallLink()} className={`${PRIMARY} self-start`}>
                  <BrandIcon name="cursor" size={16} monochrome />
                  Add to Cursor
                </a>
                <p className="text-body-sm text-content-primary/70">Nothing happened? In Cursor, open Settings, then MCP, add a new server, and paste the link.</p>
              </>
            )}
            {app === "claude-code" && (
              <>
                <Steps items={["Run this command in your terminal.", <>Start Claude Code, type <B>/mcp</B>, choose scantrix and sign in.</>]} />
                <div className="flex items-center gap-[var(--space-sm)]">
                  <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap rounded-md border border-border bg-surface-alt px-[var(--space-sm)] py-[var(--space-sm)] font-mono text-body-sm text-content-primary">
                    {claudeCodeCommand()}
                  </code>
                  <button type="button" className={SECONDARY} onClick={() => void copyText(claudeCodeCommand(), "Command copied.")} aria-label="Copy the command">
                    <Copy size={16} strokeWidth={2} aria-hidden />
                  </button>
                </div>
              </>
            )}
            {app === "other" && (
              <Steps
                items={[
                  "Any app that supports remote MCP servers works.",
                  <>
                    Add a server named <B>ScanTrix</B> with the link below. Its type is <B>Streamable HTTP</B>.
                  </>,
                  "Sign in with ScanTrix when the app asks. No API key is needed.",
                ]}
              />
            )}
          </div>

          <div className="flex items-center gap-[var(--space-sm)]">
            <span className="min-w-0 flex-1 truncate rounded-md border border-border bg-surface px-[var(--space-sm)] py-[var(--space-sm)] font-mono text-body-sm text-content-primary" title={MCP_SERVER_URL}>
              {MCP_SERVER_URL}
            </span>
            <button type="button" className={SECONDARY} onClick={() => void copyText(MCP_SERVER_URL, "ScanTrix link copied.")}>
              <Copy size={16} strokeWidth={2} aria-hidden />
              Copy link
            </button>
          </div>
        </section>

        <section className="flex flex-col gap-[var(--space-xs)]">
          <p className="text-body-sm font-semibold text-content-primary">Then try</p>
          <ul className="flex flex-wrap gap-[var(--space-xs)]">
            {EXAMPLES.map((example) => (
              <li key={example} className="rounded-pill bg-surface-alt px-[var(--space-sm)] py-[2px] text-body-sm text-content-primary/80">
                “{example}”
              </li>
            ))}
          </ul>
        </section>
      </div>
    </Modal>
  );
}
