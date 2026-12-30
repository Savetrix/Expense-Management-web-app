import type { Metadata } from "next";
import Link from "next/link";

import { DELETION_GRACE_DAYS } from "@/lib/accountDeletion";
import { SUPPORT_EMAIL } from "@/lib/legal";

// The link Google Play asks for: how to request that an account and its data
// be deleted, and what is deleted or kept. Keep it in step with the privacy
// policy (sections 5 to 7) and with the dialog in Profile (DeleteAccountDialogV2).
//
// The app's own delete only closes the account, and nothing erases the data
// after the 30 days. So every closed account, from Profile or by email, needs
// its data erased by hand on day 30, or this page isn't true.
export const metadata: Metadata = {
  title: "Delete your ScanTrix account and data | ScanTrix",
  description: "How to ask ScanTrix Technologies Inc. to delete your ScanTrix account and data, and what is deleted or kept.",
  alternates: { canonical: "/delete-account" },
};

const mail = (subject: string, body: string) => `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
const DELETE_MAIL = mail("Delete my account", "Please delete my ScanTrix account and the data linked to it.\n\nEmail address on my account: ");
const PART_MAIL = mail("Delete some of my data", "Please delete this data from my ScanTrix account, and keep the account open.\n\nEmail address on my account: \nWhat to delete: ");

const RESTORE_MAIL = mail("Restore my account", "Please restore my ScanTrix account.\n\nEmail address on my account: ");

const AFTER = `Deleted after ${DELETION_GRACE_DAYS} days`;
const DATA = [
  ["Your profile and login", AFTER],
  ["Connections to your accounting software", `Disconnected right away. ${AFTER}`],
  ["Invoice images and the details read from them", AFTER],
  ["Vendor history", AFTER],
  ["Other records in ScanTrix, such as bank transactions, reimbursements and chats", AFTER],
  ["Records the law requires us to keep", "Kept for up to six years"],
  ["Anything already in QuickBooks, Xero or your own drive", "Not affected. It stays there under that service’s rules."],
] as const;

export default function DeleteAccountPage() {
  return (
    <div className="mx-auto max-w-3xl px-5 py-12 sm:px-8 sm:py-16">
      <h1 className="text-[clamp(2rem,4.6vw,2.75rem)] font-bold leading-[1.1] tracking-[-0.025em] text-balance text-[color:var(--lp-teal-700)]">
        Delete your ScanTrix account and data
      </h1>
      <p className="mt-4 text-[17px] leading-relaxed text-[color:var(--lp-ink-2)]">
        This page is for the ScanTrix mobile app and web app, operated by ScanTrix Technologies Inc. You can ask us to
        delete your account and the data linked to it in either of these ways.
      </p>

      <div className="lp-prose mt-8 [&_h2]:scroll-mt-24 [&_h2]:text-[color:var(--lp-teal-700)]!">
        <h2 id="email">By email</h2>
        <ol>
          <li>
            Email <a href={DELETE_MAIL}>{SUPPORT_EMAIL}</a> from the address on your ScanTrix account.
          </li>
          <li>
            Use the subject <strong>Delete my account</strong>.
          </li>
          <li>We reply within 30 days to confirm that your account is closed.</li>
        </ol>

        <h2 id="web-app">In the web app</h2>
        <ol>
          <li>
            <Link href="/login">Log in to ScanTrix</Link> in a web browser, on a computer or a phone.
          </li>
          <li>
            Open your profile from the menu and choose <strong>Delete Account</strong>.
          </li>
          <li>
            Check what will be closed, type <strong>delete my account</strong>, and choose{" "}
            <strong>Delete my account</strong>.
          </li>
        </ol>
        <p>
          You are signed out right away. Companies you own are disconnected, and their team members lose access. A plan
          you bought on our website is cancelled.
        </p>
        <blockquote>
          <p>
            <strong>Bought your plan in the App Store or Google Play?</strong>{" "}
            Cancel it there as well, or you will keep
            being charged. We can&rsquo;t cancel it for you.
          </p>
        </blockquote>

        <h2 id="change-your-mind">You have {DELETION_GRACE_DAYS} days to change your mind</h2>
        <p>
          After your account is closed, we keep your data for {DELETION_GRACE_DAYS} days in case you want to come back.{" "}
          If you don&rsquo;t come back in that time, the data is deleted.
        </p>
        <p>
          To get your account and data back, email <a href={RESTORE_MAIL}>{SUPPORT_EMAIL}</a> within the{" "}
          {DELETION_GRACE_DAYS} days. Please don&rsquo;t sign up again first, because that starts a new, empty account.{" "}
          You will need to reconnect your accounting software.
        </p>

        <h2 id="what-is-deleted">What is deleted and what is kept</h2>
        <div className="lp-prose-table">
          <table>
            <thead>
              <tr>
                <th scope="col">Data</th>
                <th scope="col">What happens</th>
              </tr>
            </thead>
            <tbody>
              {DATA.map(([data, result]) => (
                <tr key={data}>
                  <td>{data}</td>
                  <td>{result}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>Save a copy of any invoices or records you need before you ask. You are responsible for keeping your own books.</p>

        <h2 id="some-data">Delete some data and keep your account</h2>
        <p>
          Email <a href={PART_MAIL}>{SUPPORT_EMAIL}</a> from the address on your account and tell us what to delete.
        </p>

        <p>
          Our <Link href="/privacy-policy">Privacy Policy</Link> has more on how we store and protect your data.
        </p>
      </div>
    </div>
  );
}
