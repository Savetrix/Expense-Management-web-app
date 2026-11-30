# Notifications: plan

30 Nov 2026. Plan only. Nothing is built.

## 1. Goal

Tell each person when ScanTrix needs them, so they do not have to open every page to find out. Show it in the app (the bell). Send email when the person wants it. Use the Dashboard's "what is pending" rules, so the numbers always agree.

## 2. What already exists

- **Bell:** `src/components/shell/NotificationBell.tsx`. It lists the last 30 toasts from `showToast()` (`src/lib/dialogManager.ts`). The list is in browser memory only. A reload clears it. No server stores it.
- **"Needs your attention":** `src/lib/dashboard/pending.ts` and `GET /api/dashboard/summary`. It counts invoices to review, bank lines to review, reimbursements waiting for you and prepayment schedules to review, for the selected company. It already applies role and page access.
- **Email:** `src/lib/email/send.ts` sends through Resend from the verified `no-reply@invoice.scantrix.ai`. The only user email today is the receipts request in `src/lib/bankFeeds/paperwork.ts`. There are no reminders.
- **Audit log:** `bank_events` (`src/lib/bankFeeds/schema.ts`, `store.ts`) records `sync.login_required`, `bank.post_failed`, `bank.paperwork_requested` and `chat.*`. It has no recipient and no read state. It is a source of events, not a notification list.
- **Plaid webhook:** `src/app/api/plaid/webhook` tells our server about new bank lines and a bank that needs sign-in again.
- **Lost accounting connection:** the backend sets `status: "reconnect_required"`. Only the Integrations page shows it.
- **Does not exist:** a scheduled job in the web app, a saved notification list, notification settings, a backend notification endpoint, and mobile push. The mobile app has `expo-notifications` installed, but no code uses it.
- **PRD** (`~/Downloads/ScanTrix Nov 2026 PRD.md`): no notification requirements.

**Main limit:** the web app stores no user tokens (the backend allows one session per account). So it cannot read a person's invoices or claims while they are away. Every email sent while a person is away must start on the backend.

## 3. What triggers a notification

| Event | Source in code | Who gets it | Channel | Default |
|---|---|---|---|---|
| Invoices to review | `postedStatus: "pending"` | owner, admin, accountant; contributor with Invoices | in-app, digest | on |
| Invoice could not be read or posted | `postedStatus: "failed"` | uploader, owner, admin | in-app, digest | on |
| Bank lines to review after a sync | Plaid webhook, `countBankToReview` | owner, admin, accountant | in-app, digest | on |
| Bank needs sign-in again | item `login_required` | owner, admin | in-app, instant | on |
| Bank line failed to post | `bank.post_failed` | owner, admin, accountant | in-app, digest | on |
| Receipts asked for bank lines | `bank.paperwork_requested` | the person asked | in-app, instant (exists) | on |
| Reimbursement sent to you to approve | `claim.approver` | the approver | in-app, digest | on |
| Your reimbursement approved, rejected or paid | `ClaimStatus` | the claimant | in-app, instant | on |
| Prepayment schedule to review | `displayStatus: "review"` | owner, admin, accountant | in-app, digest | on |
| Accounting connection lost | `reconnect_required` | owner, admin | in-app, instant | on |
| Team invite | backend email (exists) | the invited person | email | on |
| Plan payment failed | subscription `past_due` | plan owner | in-app, instant | on |
| Trial ends in 3 days (guess) | `trialEndsAt` | plan owner | in-app, instant | on |
| Invoice posted by Autopilot (guess) | `postedStatus: "auto"` | uploader | in-app | off |

Month-end has a backend only for prepayments today. Deferred income, fixed assets and accruals have no saved data, so they cannot trigger anything yet.

## 4. Channels

- **In-app:** event → save one notification for each recipient → bell count → list → click opens the item. The pending counts show at the top of the list. Toasts stay on screen but leave the bell, because they confirm your own click and are not news.
- **Instant email:** only when work stops or a person waits on you. Each one blocks posting or money until someone acts.
- **Daily digest:** for counts that build up during the day. One email a day is useful; one email per invoice is noise, and people then turn email off.
- Digest flow: daily job → each person with the digest on → counts for each company → skip if all zero → one email → mark as sent.

## 5. Who gets what

Roles come from `src/lib/bankFeeds/door.ts` and `src/lib/pageAccess.ts`.

- **owner, admin:** all company events. Only they get bank sign-in and connection-lost emails, because only they can reconnect.
- **accountant:** invoices, bank lines, prepayments, failures and claims sent to them. A lost connection shows in the bell only.
- **contributor:** their own items only. `canOpenPage` removes items for pages they cannot open. Never bank lines or month-end.
- **Plan events:** the owner, and the team admin whose card pays (`src/store/quickBooks/teamBillingApi.ts`).
- **Approver** is set on each claim. It is not a role.

## 6. Per-user settings

- A "Notifications" section on the Account page, which every role can open.
- For each event group, email is Off, Instant or Daily digest. In-app is always on.
- Digest time: default 8:00 in the person's time zone (guess).
- Settings apply to all the person's companies. Muting one company comes later.
- The bell shows only the company selected in the header, like the Dashboard.
- The digest has one section for each company with something pending.

## 7. Web app alone vs Nikhil's API

**Web app alone:**

1. The bell shows the pending counts and links from `GET /api/dashboard/summary`. No new storage.
2. Toasts stop going into the bell.
3. A bell line when a bank needs sign-in, read from our MongoDB.
4. The bell list screen and the settings screen.
5. `GET /api/notifications/bank-counts`, checked with `WEB_APP_SERVICE_KEY`, so the backend digest job can get bank counts from our MongoDB.

**Needs Nikhil's API:**

1. A `notifications` collection: `userId`, `qbConnectionId`, `type`, `title`, `link`, `createdAt`, `readAt`, `emailedAt`.
2. `GET /notifications`, `POST /notifications/read`, `GET` and `PUT /notifications/settings`.
3. Create notifications where the backend changes state: invoice failed, claim sent or decided, connection lost, payment failed, trial ending.
4. `POST /notifications/events`, checked with `WEB_APP_SERVICE_KEY`. Our server sends bank events to it. The backend picks recipients by role, because only it can read company members without a user token.
5. Instant email through Resend when a notification is created and the setting is Instant. Not more than once in 24 hours for the same item.
6. A daily job on Render that builds and sends each digest.

## 8. Suggested order

1. Web: the bell shows pending counts; toasts leave the bell; bank sign-in line.
2. Nikhil: collection, list, read and settings endpoints. Web: bell list and settings screen.
3. Nikhil: claim and connection-lost events with instant email. Web: send bank events.
4. Nikhil: daily digest job. Web: bank-counts route.
5. Later: invoice, plan and trial events; mobile push.

## 9. Open questions for Saurabh

1. Digest time: 8:00 in each person's time zone, or one fixed time? Weekdays only?
2. One digest for all companies, or one email for each company?
3. Can a person turn off the urgent emails (connection lost, payment failed)?
4. Should accountants get an email when the connection is lost, if only an owner or admin can fix it?
5. Contributors: email when their invoice is posted, or only when it fails?
6. Should a claim that waits for approval send a reminder? After how many days?
7. Should a receipts request send a reminder if nobody uploads? After how many days?
8. When the other three month-end types get a backend, should each type be its own line in the digest?
