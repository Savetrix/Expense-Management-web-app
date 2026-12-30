// All the text for /compare and the three /compare/<slug> pages lives here.
// The pages (src/app/compare/) and the template
// (src/components/compare/ComparisonTemplate.tsx) only lay it out.
//
// Writing text:
//   - Text fields marked `Rich` accept **bold**, *italic*, [link text](address)
//     for ScanTrix pages ("/faq", "/#pricing"), and [^key] to cite a source.
//   - Never link to another company's page in the text. Add the page to SOURCES
//     and cite it: the reader sees a small [1], and the page's "Sources" list
//     links to it with rel="nofollow". Numbers follow reading order by themselves.
//   - When you recheck a page's sources, update its `sourcesChecked` date.
//   - A section is a heading and a list of blocks: { p }, { list }, { table } or
//     { note } (small grey text, e.g. "Facts checked on ...").
//   - Sections marked optional below can be left out; the page skips them.
//   - While a page's questions still contain "[Placeholder]", its FAQ is left
//     out of the structured data, so placeholder text never reaches search engines.
//
// To publish: set COMPARE_PUBLISHED to true. That one switch takes all four
// pages off noindex and adds them to the sitemap (src/app/sitemap.ts).

/** false: all four pages are noindex and left out of the sitemap. */
export const COMPARE_PUBLISHED = false;

/** A string that may contain **bold**, *italic*, [link text](address) and [^source-key]. */
export type Rich = string;

export interface CompareTable {
  /** Read by screen readers only. */
  caption: string;
  /** Column headings. The first column holds each row's label. */
  head: string[];
  rows: Rich[][];
}

export type Block = { p: Rich } | { list: Rich[] } | { table: CompareTable } | { note: Rich };

export interface Section {
  heading: string;
  blocks: Block[];
}

export interface CompareFaq {
  question: string;
  answer: Rich;
}

export interface Comparison {
  /** URL-safe; the page lives at /compare/<slug>. */
  slug: string;
  /** The competitor's name, as used in the breadcrumb. */
  competitor: string;
  /** The date shown above the page's "Sources" list. */
  sourcesChecked: string;
  /** <title>, also the social sharing title. */
  metaTitle: string;
  /** Meta description, also the social sharing description. */
  metaDescription: string;
  /** One or two sentences on the /compare card. */
  cardSummary: string;
  h1: string;
  /** The short answer under the H1. */
  shortAnswer: Rich;
  /** Optional small line under the first button. */
  ctaNote?: string;

  // The sections, in the order the page shows them.
  /** Optional: what each product is. */
  definitions?: Section;
  /** The side-by-side table. */
  sideBySide: Section;
  whyChoose: Section;
  /** Optional: what the competitor costs. */
  cost?: Section;
  monthEnd: Section;
  /** When the competitor is the better choice. */
  competitorBetter: Section;
  /** Optional: how the competitor compares with other tools. */
  otherComparisons?: Section;
  faqs: { heading: string; items: CompareFaq[] };
  closing: {
    heading: string;
    /** Optional line inside the closing block, above the button. */
    text?: Rich;
    /** Optional line under the closing block, e.g. "Read next: ...". */
    readNext?: Rich;
    /** Optional small print at the very end. */
    disclaimer?: Rich;
  };
}

export const COMPARE_INDEX = {
  metaTitle: "Compare ScanTrix | ScanTrix",
  metaDescription: 
    "Compare ScanTrix with Dext, Hubdoc and AutoEntry on documents, line items, cost, receipts and month end in QuickBooks Online or Xero.",
  h1: "Compare ScanTrix",
  intro: "See how ScanTrix compares with Dext, Hubdoc and AutoEntry for month end in QuickBooks Online or Xero.",
};

/** A page that backs a claim. Cite it in any Rich text with [^key]. */
export interface Source {
  publisher: string;
  title: string;
  url: string;
}

const SOURCES: Record<string, Source> = {
  "dext-about": {
    publisher: "Dext Help Centre",
    title: "What is Dext, and who is it for?",
    url: "https://help.dext.com/en/articles/105688-what-is-dext-and-who-is-it-for",
  },
  "dext-rename": {
    publisher: "Accounting Today",
    title: "Receipt Bank changes name to Dext",
    url: "https://www.accountingtoday.com/news/receipt-bank-has-changed-its-name-to-dext",
  },
  "dext-plans": {
    publisher: "Dext Help Centre",
    title: "Dext plans for businesses",
    url: "https://help.dext.com/en/articles/647776-dext-plans-for-businesses",
  },
  "dext-paperwork": {
    publisher: "Dext Help Centre",
    title: "How to request paperwork for bank transactions in Dext",
    url: "https://help.dext.com/en/articles/416736-requesting-paperwork-for-bank-transactions",
  },
  "dext-prepayments": {
    publisher: "Dext Help Centre",
    title: "How to use Prepayments in Dext",
    url: "https://help.dext.com/en/articles/386537-how-to-use-prepayments-in-dext",
  },
  "dext-pricing": {
    publisher: "Dext",
    title: "Dext pricing for businesses",
    url: "https://dext.com/us/business/pricing",
  },
  "dext-extraction": {
    publisher: "Dext",
    title: "Extraction pricing",
    url: "https://dext.com/us/business/pricing/extraction-pricing",
  },
  "dext-partner": {
    publisher: "Dext",
    title: "Dext partner pricing",
    url: "https://dext.com/us/partner/pricing",
  },
  "hubdoc-home": {
    publisher: "Hubdoc",
    title: "Document and data capture software",
    url: "https://www.hubdoc.com/",
  },
  "hubdoc-features": {
    publisher: "Hubdoc",
    title: "How it works",
    url: "https://www.hubdoc.com/how-it-works",
  },
  "hubdoc-pricing": {
    publisher: "Hubdoc",
    title: "Pricing",
    url: "https://www.hubdoc.com/pricing",
  },
  "xero-hubdoc-guide": {
    publisher: "Xero",
    title: "Partner guide to using Hubdoc",
    url: "https://www.xero.com/us/partner-toolkit/switch-to-xero/start-using-hubdoc/",
  },
  "xero-line-items": {
    publisher: "Xero Product Ideas",
    title: "Hubdoc: extract all line item details (Xero's reply, July 31, 2025)",
    url: "https://productideas.xero.com/forums/940636-for-accountants-bookkeepers/suggestions/45007846-hubdoc-extract-all-line-item-details-including-i",
  },
  "xero-pricing": {
    publisher: "Xero",
    title: "Pricing plans",
    url: "https://www.xero.com/us/pricing-plans/",
  },
  "quickbooks-receipts": {
    publisher: "QuickBooks Help",
    title: "Upload receipts and bills to QuickBooks Online",
    url: "https://quickbooks.intuit.com/learn-support/en-us/help-article/import-transactions/upload-receipts-bills-quickbooks-online/L862MmZHn_US_en_US",
  },
  "autoentry-sage": {
    publisher: "Sage",
    title: "Sage announces acquisition of AutoEntry",
    url: "https://www.sage.com/investors/investor-downloads/press-releases/2019/09/27/sage-announces-acquisition-of-autoentry/",
  },
  "autoentry-software": {
    publisher: "AutoEntry Help Center",
    title: "What accountancy packages does AutoEntry integrate with?",
    url: "https://help.autoentry.com/en/articles/1312830-what-accountancy-packages-does-autoentry-integrate-with",
  },
  "autoentry-pricing": {
    publisher: "AutoEntry",
    title: "Pricing",
    url: "https://www.autoentry.com/pricing",
  },
  "autoentry-line-items": {
    publisher: "AutoEntry Help Center",
    title: "Line Item Extraction",
    url: "https://help.autoentry.com/en/articles/1312981-line-item-extraction",
  },
  "autoentry-auto-publish": {
    publisher: "AutoEntry Help Center",
    title: "Auto-Publish",
    url: "https://help.autoentry.com/en/articles/1313041-auto-publish",
  },
  "autoentry-features": {
    publisher: "AutoEntry",
    title: "AutoEntry for accountants and bookkeepers",
    url: "https://www.autoentry.com/accountants-and-bookkeepers",
  },
  "autoentry-expenses": {
    publisher: "AutoEntry Help Center",
    title: "Expenses features overview",
    url: "https://help.autoentry.com/en/articles/1929088-expenses-overview",
  },
  "autoentry-manage-credits": {
    publisher: "AutoEntry Help Center",
    title: "Manage AutoEntry credits",
    url: "https://help.autoentry.com/en/articles/15705158-manage-autoentry-credits",
  },
  "autoentry-credits": {
    publisher: "AutoEntry Help Center",
    title: "AutoEntry credits explained",
    url: "https://help.autoentry.com/en/articles/6007778-autoentry-credits-explained",
  },
  "autoentry-with-sage": {
    publisher: "AutoEntry",
    title: "AutoEntry and Sage",
    url: "https://www.autoentry.com/integrations/sage",
  },
  "autoentry-times": {
    publisher: "AutoEntry Help Center",
    title: "Invoice and statement processing times",
    url: "https://help.autoentry.com/en/articles/1313005-how-long-does-processing-take",
  },
  "expensify-pricing": {
    publisher: "Expensify",
    title: "Pricing",
    url: "https://www.expensify.com/pricing",
  },
};

const DEXT: Comparison = {
  slug: "dext",
  competitor: "Dext",
  sourcesChecked: "December 23, 2026",
  metaTitle: "ScanTrix vs Dext: A Dext Alternative for Accountants",
  metaDescription:
    "Looking for a Dext alternative for QuickBooks Online or Xero? Compare document limits, line items, receipts, prepaid costs and month end.",
  cardSummary: "ScanTrix has unlimited scans on every plan. Dext's US base plan includes 250 documents a month.",
  h1: "ScanTrix vs Dext: a Dext alternative for month end",
  shortAnswer:
    "ScanTrix is a Dext alternative for accountants and bookkeepers who use QuickBooks Online or Xero, and the better choice for month end. Scans are unlimited, every invoice is read line by line, and bills, bank lines, receipts and prepaid costs clear in one place. Dext's US base plan includes 250 documents and 5 users.",
  ctaNote: "14 days free. No card needed.",

  definitions: {
    heading: "What are ScanTrix and Dext?",
    blocks: [
      {
        p: "**ScanTrix** helps accountants close the month. It clears bills, bank lines, receipts, prepaid costs and reimbursements in one place, and posts to QuickBooks Online or Xero.",
      },
      {
        p: "**Dext** is a bookkeeping automation platform[^dext-about] for accountants, bookkeepers and businesses. It captures receipts and invoices and sends them to accounting software. It was called Receipt Bank until 2021.[^dext-rename]",
      },
    ],
  },

  sideBySide: {
    heading: "ScanTrix and Dext side by side",
    blocks: [
      {
        note: "Facts checked on December 23, 2026. Dext details are for its US business plan unless we say otherwise.",
      },
      {
        table: {
          caption: "ScanTrix and Dext side by side",
          head: ["What you need", "ScanTrix", "Dext"],
          rows: [
            [
              "Accounting software",
              "QuickBooks Online and Xero",
              "More than 36 integrations,[^dext-plans] including QuickBooks, Xero and Sage",
            ],
            [
              "Documents",
              "Unlimited scans on every plan",
              "250 a month on the base plan.[^dext-plans] Reading then pauses until the monthly reset, unless you upgrade",
            ],
            [
              "Team members",
              "Unlimited on Enterprise plans. The Individual plan is priced per user.",
              "5 users on the base plan,[^dext-plans] with more on larger plans",
            ],
            [
              "Invoice line items",
              "Reads every invoice line by line",
              "5 documents a month on the base plan,[^dext-plans] then a charge for each extra one",
            ],
            [
              "Missing receipts",
              "Request them from the bank line",
              "Request them from the bank transaction.[^dext-paperwork] The person must have signed in to Dext's mobile app",
            ],
            [
              "Prepaid costs",
              "Monthly schedule posted to your books",
              "Monthly journals[^dext-prepayments] for Xero, QuickBooks Online and MYOB",
            ],
            [
              "Expense claims",
              "Approve a claim and its bill goes to your books",
              "Expense claims and approvals[^dext-plans]",
            ],
            ["Free trial", "14 days, no card needed", "14 days[^dext-pricing], no card needed"],
          ],
        },
      },
      {
        note: "Plans change. See [ScanTrix pricing](/#pricing) and Dext pricing[^dext-pricing] for today's prices.",
      },
    ],
  },

  whyChoose: {
    heading: "Why ScanTrix is better than Dext for month end",
    blocks: [
      {
        list: [
          "**No monthly document limit.** ScanTrix scans are unlimited on every plan. Dext's US base plan stops reading new documents after 250 a month, until the reset or an upgrade.[^dext-plans]",
          "**Every line on every invoice.** ScanTrix reads each invoice line by line. Dext's base plan includes 5 documents with line items a month, then charges for each extra one.[^dext-plans]",
          "**Room for the whole team.** ScanTrix Enterprise plans have unlimited users. Dext's base plan covers 5.[^dext-plans]",
          "**The month end jobs sit together.** Bills, bank lines, missing receipts, prepaid costs and reimbursements clear in one place.",
          "**You know why a bill needs you.** If ScanTrix isn't sure, the bill waits in your review queue with the reason.",
          "**Invoices reach the right books.** Each company has its own email address, and only senders you approve get in.",
        ],
      },
    ],
  },

  cost: {
    heading: "How much does Dext cost?",
    blocks: [
      {
        p: "Dext's US business plan starts at $25.21 a month, billed yearly at $302.50,[^dext-pricing] before tax. It covers 250 documents a month and 5 users. Some jobs cost extra once you use up the monthly allowance.",
      },
      {
        table: {
          caption: "Dext extraction allowances and extra charges",
          head: ["Job", "Included each month", "After that"],
          rows: [
            ["Line item extraction", "5 documents", "$0.50 each, or $20.50 a month for 50[^dext-extraction]"],
            ["Bank statement extraction", "10 sheets", "$0.32 each, or $13 a month for 50[^dext-extraction]"],
            ["Supplier statement extraction", "5 statements", "$0.50 each, or $20.50 a month for 50[^dext-extraction]"],
          ],
        },
      },
      {
        p: "Accounting firms get a separate Dext plan, priced per client.[^dext-partner] Say you handle 55 invoices with line items in a month. On Dext's base plan, 50 of them are extra, which adds $20.50 to $25. ScanTrix scans are unlimited on every plan, so a busy month doesn't add scan charges.",
      },
    ],
  },

  monthEnd: {
    heading: "How ScanTrix helps at month end",
    blocks: [
      { p: "Closing the month is a lot of small jobs, and most are waiting on something. ScanTrix puts them in one place." },
      {
        list: [
          "**Bills:** Forward, upload or snap an invoice. ScanTrix reads it, matches the vendor and checks for duplicates. If it isn't sure, the bill waits for you with the reason.",
          "**Bank lines:** Give each line an account, or match it to the bill it paid.",
          "**Missing receipts:** Pick the bank lines with no receipt and ask the right teammate.",
          "**Prepaid costs:** Spread a yearly cost over the months it covers, then post the monthly entries.",
          "**Reimbursements:** Review a claim, approve it, and the bill goes to your books.",
        ],
      },
      { p: "You stay in control. Automatic posting is a switch on each company. You review and close." },
    ],
  },

  competitorBetter: {
    heading: "When Dext may suit you",
    blocks: [
      {
        p: "Dext may suit you if your books are in Sage or other software that ScanTrix doesn't connect to yet. It also has add-ons for online store sales, and for paying suppliers in the UK and Canada.",
      },
    ],
  },

  otherComparisons: {
    heading: "How Dext compares with other tools",
    blocks: [
      { p: "People often compare Dext with these tools too. Here is the main difference for each one." },
      {
        table: {
          caption: "How Dext compares with other tools",
          head: ["Comparison", "Main difference"],
          rows: [
            [
              "Dext vs Hubdoc",
              "Dext reads line items, within a monthly allowance. Hubdoc has unlimited usage,[^hubdoc-pricing] but Xero said in 2025 that it had no plans to extract more line item detail.[^xero-line-items]",
            ],
            [
              "Dext vs QuickBooks receipts",
              "QuickBooks Online lets you upload a receipt or bill and review the transaction it creates.[^quickbooks-receipts] Dext is a separate tool that adds supplier rules and approvals.",
            ],
            [
              "Dext vs Xero",
              "Xero's US plans include Smart Document Capture.[^xero-pricing] Dext is a separate tool that also works with other accounting software.",
            ],
            [
              "Dext vs AutoEntry",
              "Dext plans are based on documents and users. AutoEntry uses monthly credits, with unlimited users.[^autoentry-pricing]",
            ],
            [
              "Dext vs Expensify",
              "Expensify focuses on expense reports, approvals and paying people back.[^expensify-pricing] Dext focuses on getting bills and receipts into the books.",
            ],
          ],
        },
      },
      {
        p: "If you use QuickBooks Online or Xero, ScanTrix brings unlimited scans, line by line reading and the month end jobs together in one tool.",
      },
    ],
  },

  faqs: {
    heading: "Common questions",
    items: [
      {
        question: "Is ScanTrix better than Dext?",
        answer:
          "For month end in QuickBooks Online or Xero, we think so. ScanTrix has unlimited scans on every plan and reads every invoice line by line. Dext's US base plan includes 250 documents a month, and 5 of them with line items.[^dext-plans] Dext connects to more accounting software.",
      },
      {
        question: "Is ScanTrix a good Dext alternative for accountants?",
        answer:
          "Yes, if your clients use QuickBooks Online or Xero. Each company gets its own email address for invoices, and scans are unlimited on every plan. Bills, bank lines, receipts and prepaid costs clear in one place at month end.",
      },
      {
        question: "How much does Dext line item extraction cost?",
        answer:
          "Dext's US base plan includes 5 documents a month with line items. After that, each one costs $0.50, or you can buy 50 a month for $20.50.[^dext-extraction] We checked these prices on December 23, 2026.",
      },
      {
        question: "Do I need Dext or ScanTrix if I have QuickBooks Online?",
        answer:
          "Not always. QuickBooks Online can read uploaded receipts and bills,[^quickbooks-receipts] which may be enough for a few each month. A separate tool helps when you handle many bills or several companies, or spend month end chasing receipts.",
      },
      {
        question: "Can Dext and ScanTrix both handle prepaid expenses?",
        answer:
          "Yes. Both spread a prepaid cost over the months it covers and post monthly entries to QuickBooks Online or Xero.[^dext-prepayments]",
      },
      {
        question: "Can I try ScanTrix while I still use Dext?",
        answer: "Yes. Use a few invoices that you haven't put through Dext, so the same bill doesn't post twice.",
      },
      {
        question: "Does ScanTrix post bills without asking me?",
        answer:
          "Only if you switch on automatic posting for that company, and only when it is sure. Other bills wait in your review queue.",
      },
    ],
  },

  closing: {
    heading: "Start your next month end with less to chase",
    readNext:
      "Read next: [How to clear a month-end accounts payable backlog](/blog/clear-month-end-accounts-payable-backlog) and [ScanTrix questions and answers](/faq)",
    disclaimer: "*Dext is a trademark of its owner. ScanTrix is not connected with or endorsed by Dext.*",
  },
};

const HUBDOC: Comparison = {
  slug: "hubdoc",
  competitor: "Hubdoc",
  sourcesChecked: "December 23, 2026",
  metaTitle: "ScanTrix vs Hubdoc: A Hubdoc Alternative",
  metaDescription: "Looking for a Hubdoc alternative for Xero or QuickBooks Online? Compare line items, cost, bank lines, receipts, prepaid costs and month end.",
  cardSummary: "ScanTrix reads every invoice line by line. Hubdoc collects documents and reads the key details.",
  h1: "ScanTrix vs Hubdoc: a Hubdoc alternative for month end",
  shortAnswer: "ScanTrix is a Hubdoc alternative for accountants and bookkeepers who use QuickBooks Online or Xero, and the better choice for month end. Hubdoc collects documents and reads the key details. ScanTrix reads every invoice line by line, and also clears bank lines, missing receipts, prepaid costs and reimbursements in one place.",
  ctaNote: "14 days free. No card needed.",

  definitions: {
    heading: "What are ScanTrix and Hubdoc?",
    blocks: [
      { p: "**ScanTrix** helps accountants close the month. It clears bills, bank lines, receipts, prepaid costs and reimbursements in one place, and posts to QuickBooks Online or Xero." },
      { p: "**Hubdoc** is a document capture tool from Xero. It collects bills, receipts and statements, reads details such as the supplier, amount, invoice number and due date,[^hubdoc-home] and creates transactions in Xero or QuickBooks Online." },
    ],
  },

  sideBySide: {
    heading: "ScanTrix and Hubdoc side by side",
    blocks: [
      { note: "Facts checked on December 23, 2026." },
      {
        table: {
          caption: "ScanTrix and Hubdoc side by side",
          head: ["What you need", "ScanTrix", "Hubdoc"],
          rows: [
            [
              "Accounting software",
              "QuickBooks Online and Xero",
              "Xero, QuickBooks Online and Bill.com[^hubdoc-features]",
            ],
            [
              "Documents",
              "Unlimited scans on every plan",
              "Unlimited usage[^hubdoc-pricing]",
            ],
            [
              "Invoice line items",
              "Reads every invoice line by line",
              "Reads key fields such as contact, date, total and invoice number.[^xero-hubdoc-guide] Xero has no plans to add more line item detail[^xero-line-items]",
            ],
            [
              "Bank",
              "Give each bank line an account, or match it to the bill it paid",
              "Published documents match to the bank feed[^xero-hubdoc-guide] in Xero",
            ],
            [
              "Missing receipts",
              "Request them from the bank line",
              "Not listed on Hubdoc's features page[^hubdoc-features]",
            ],
            [
              "Prepaid costs",
              "Monthly schedule posted to your books",
              "Not listed on Hubdoc's features page[^hubdoc-features]",
            ],
            [
              "Expense claims",
              "Approve a claim and its bill goes to your books",
              "Not listed on Hubdoc's features page[^hubdoc-features]",
            ],
            [
              "File storage",
              "Saves originals to Google Drive or OneDrive",
              "Stores documents online, and copies them to Box[^hubdoc-features]",
            ],
            [
              "Free trial",
              "14 days, no card needed",
              "30 days, no card needed[^hubdoc-pricing]",
            ],
          ],
        },
      },
      { note: "Plans change. See [ScanTrix pricing](/#pricing) and Hubdoc pricing[^hubdoc-pricing] for today's prices." },
    ],
  },

  whyChoose: {
    heading: "Why ScanTrix is better than Hubdoc for month end",
    blocks: [
      {
        list: [
          "**You get the lines, not only the total.** ScanTrix reads every invoice line by line. Xero said in July 2025 that it had no plans to extract more line item detail in Hubdoc.[^xero-line-items]",
          "**Missing receipts get chased.** Pick the bank lines with no receipt and send the request from there.",
          "**Prepaid costs are handled.** ScanTrix spreads the cost over the months it covers and posts the monthly entries.",
          "**Expense claims sit with everything else.** Review a claim, approve it, and the bill goes to your books.",
          "**You know why a bill needs you.** If ScanTrix isn't sure, the bill waits in your review queue with the reason.",
          "**Invoices reach the right books.** Each company has its own email address, and only senders you approve get in.",
        ],
      },
    ],
  },

  cost: {
    heading: "How much does Hubdoc cost?",
    blocks: [
      { p: "It depends on the accounting software you use." },
      {
        table: {
          caption: "How much does Hubdoc cost?",
          head: ["Your accounting software", "Hubdoc cost"],
          rows: [
            [
              "Xero Early, Growing or Established",
              "Included in the plan[^xero-hubdoc-guide]",
            ],
            [
              "Xero Cashbook or Xero Ledger",
              "Not included, and billed separately[^xero-hubdoc-guide]",
            ],
            [
              "QuickBooks Online",
              "$12 a month[^hubdoc-pricing] after a 30-day free trial",
            ],
          ],
        },
      },
      { p: "If Hubdoc comes with your Xero plan, compare more than the price. Count the time your team spends adding invoice lines, chasing receipts and working out prepaid costs by hand." },
    ],
  },

  monthEnd: {
    heading: "How ScanTrix helps at month end",
    blocks: [
      { p: "Closing the month is a lot of small jobs, and most are waiting on something. ScanTrix puts them in one place." },
      {
        list: [
          "**Bills:** Forward, upload or snap an invoice. ScanTrix reads it, matches the vendor and checks for duplicates. If it isn't sure, the bill waits for you with the reason.",
          "**Bank lines:** Give each line an account, or match it to the bill it paid.",
          "**Missing receipts:** Pick the bank lines with no receipt and ask the right teammate.",
          "**Prepaid costs:** Spread a yearly cost over the months it covers, then post the monthly entries.",
          "**Reimbursements:** Review a claim, approve it, and the bill goes to your books.",
        ],
      },
      { p: "You stay in control. Automatic posting is a switch on each company. You review and close." },
    ],
  },

  competitorBetter: {
    heading: "When Hubdoc may suit you",
    blocks: [
      { p: "Hubdoc may suit you if it already comes with your Xero plan, your invoices are simple, and you mainly want to collect and store documents." },
    ],
  },

  otherComparisons: {
    heading: "How Hubdoc compares with other tools",
    blocks: [
      { p: "People often compare Hubdoc with these tools too. Here is the main difference for each one." },
      {
        table: {
          caption: "How Hubdoc compares with other tools",
          head: ["Comparison", "Main difference"],
          rows: [
            [
              "Hubdoc vs Dext",
              "Hubdoc has unlimited usage.[^hubdoc-pricing] Dext reads line items, but its US base plan includes 250 documents a month, and 5 with line items.[^dext-plans]",
            ],
            [
              "Hubdoc vs Xero",
              "Xero's US plans now list Smart Document Capture,[^xero-pricing] which reads documents inside Xero. Hubdoc is a separate tool that also works with QuickBooks Online.",
            ],
            [
              "Hubdoc vs AutoEntry",
              "Hubdoc has one monthly price outside Xero plans. AutoEntry uses monthly credits[^autoentry-pricing] and can read line items for an extra credit.",
            ],
            [
              "Hubdoc vs Expensify",
              "Hubdoc focuses on collecting bills and receipts. Expensify focuses on expense reports, approvals and paying people back.[^expensify-pricing]",
            ],
          ],
        },
      },
      { p: "If you use QuickBooks Online or Xero, ScanTrix brings unlimited scans, line by line reading and the month end jobs together in one tool." },
    ],
  },

  faqs: {
    heading: "Common questions",
    items: [
      {
        question: "Is ScanTrix better than Hubdoc?",
        answer: "For month end in QuickBooks Online or Xero, we think so. ScanTrix reads every invoice line by line and helps with bank lines, missing receipts, prepaid costs and reimbursements. Hubdoc is a good fit if you only need to collect and store documents.",
      },
      {
        question: "Is Hubdoc free with Xero?",
        answer: "Hubdoc is included in Xero's Early, Growing and Established plans. It is not included with Xero Cashbook or Xero Ledger.[^xero-hubdoc-guide] We checked this on December 23, 2026.",
      },
      {
        question: "Does Hubdoc work with QuickBooks Online?",
        answer: "Yes. Hubdoc can send documents and their details to QuickBooks Online. Its listed price is $12 a month after a 30-day free trial.[^hubdoc-pricing] ScanTrix also works with QuickBooks Online.",
      },
      {
        question: "Does Hubdoc extract line items?",
        answer: "Hubdoc reads key fields such as the contact, date, total and invoice number.[^xero-hubdoc-guide] In July 2025, Xero said it had no further developments planned for extracting more line item details.[^xero-line-items] ScanTrix reads every invoice line by line.",
      },
      {
        question: "Is Hubdoc being replaced?",
        answer: "We found no notice from Xero that Hubdoc is closing, as of December 23, 2026. Xero's US plans now list Smart Document Capture.[^xero-pricing] Check with Xero before you change your setup.",
      },
      {
        question: "Can I try ScanTrix while I still use Hubdoc?",
        answer: "Yes. Use a few invoices that you haven't put through Hubdoc, so the same bill doesn't post twice.",
      },
    ],
  },

  closing: {
    heading: "Start your next month end with less to chase",
    readNext: "Read next: [ScanTrix vs Dext](/compare/dext), [How to clear a month-end accounts payable backlog](/blog/clear-month-end-accounts-payable-backlog) and [ScanTrix questions and answers](/faq)",
    disclaimer: "*Hubdoc and Xero are trademarks of their owners. ScanTrix is not endorsed by Hubdoc or Xero.*",
  },
};

const AUTOENTRY: Comparison = {
  slug: "autoentry",
  competitor: "AutoEntry",
  sourcesChecked: "December 23, 2026",
  metaTitle: "ScanTrix vs AutoEntry: An AutoEntry Alternative",
  metaDescription: "Looking for an AutoEntry alternative for QuickBooks Online or Xero? Compare credits, cost, line items, receipts, prepaid costs and month end.",
  cardSummary: "ScanTrix has no credits to count. AutoEntry uses monthly credits for every document it reads.",
  h1: "ScanTrix vs AutoEntry: an AutoEntry alternative for month end",
  shortAnswer: "ScanTrix is an AutoEntry alternative for accountants and bookkeepers who use QuickBooks Online or Xero, and the better choice for month end. There are no credits to count. Scans are unlimited, every invoice is read line by line, and bills, bank lines, receipts and prepaid costs clear in one place.",
  ctaNote: "14 days free. No card needed.",

  definitions: {
    heading: "What are ScanTrix and AutoEntry?",
    blocks: [
      { p: "**ScanTrix** helps accountants close the month. It clears bills, bank lines, receipts, prepaid costs and reimbursements in one place, and posts to QuickBooks Online or Xero." },
      { p: "**AutoEntry** is a data entry tool owned by Sage since 2019.[^autoentry-sage] It reads invoices, receipts, expenses and statements and sends them to accounting software. You pay with monthly credits." },
    ],
  },

  sideBySide: {
    heading: "ScanTrix and AutoEntry side by side",
    blocks: [
      { note: "Facts checked on December 23, 2026. AutoEntry details are for its standalone US dollar plans." },
      {
        table: {
          caption: "ScanTrix and AutoEntry side by side",
          head: ["What you need", "ScanTrix", "AutoEntry"],
          rows: [
            [
              "Accounting software",
              "QuickBooks Online and Xero",
              "Sage, QuickBooks, Xero, MYOB, FreeAgent and others[^autoentry-software]",
            ],
            [
              "Documents",
              "Unlimited scans on every plan",
              "Monthly credits, from 50 to 2,500[^autoentry-pricing]",
            ],
            [
              "Invoice line items",
              "Reads every invoice line by line",
              "Off until you turn it on, then 1 extra credit for each invoice[^autoentry-line-items]",
            ],
            [
              "Automatic posting",
              "One switch on each company, and unsure bills wait for review",
              "Set up supplier by supplier[^autoentry-auto-publish]",
            ],
            [
              "Missing receipts",
              "Request them from the bank line",
              "Not listed on AutoEntry's features page[^autoentry-features]",
            ],
            [
              "Prepaid costs",
              "Monthly schedule posted to your books",
              "Not listed on AutoEntry's features page[^autoentry-features]",
            ],
            [
              "Expense claims",
              "Approve a claim and its bill goes to your books",
              "Expense reports, approvals and mileage[^autoentry-expenses]",
            ],
            [
              "Team members",
              "Unlimited on Enterprise plans. The Individual plan is priced per user.",
              "Unlimited on every plan[^autoentry-pricing]",
            ],
            [
              "Free trial",
              "14 days, no card needed",
              "25 credits, no card needed[^autoentry-pricing]",
            ],
          ],
        },
      },
      { note: "Plans change. See [ScanTrix pricing](/#pricing) and AutoEntry pricing[^autoentry-pricing] for today's prices." },
    ],
  },

  whyChoose: {
    heading: "Why ScanTrix is better than AutoEntry for month end",
    blocks: [
      {
        list: [
          "**No credits to count.** ScanTrix scans are unlimited on every plan. AutoEntry takes credits for every document it reads.[^autoentry-credits]",
          "**Every line on every invoice.** ScanTrix reads each invoice line by line. AutoEntry doubles the credits, from 1 to 2, when you want the lines.[^autoentry-credits]",
          "**Busy months don't add scan charges.** If you go over your AutoEntry credits, the extra use is billed with a 10% extra charge.[^autoentry-manage-credits]",
          "**Missing receipts get chased.** Pick the bank lines with no receipt and send the request from there.",
          "**Prepaid costs are handled.** ScanTrix spreads the cost over the months it covers and posts the monthly entries.",
          "**You know why a bill needs you.** If ScanTrix isn't sure, the bill waits in your review queue with the reason.",
        ],
      },
    ],
  },

  cost: {
    heading: "How much does AutoEntry cost?",
    blocks: [
      { p: "AutoEntry's US dollar plans start at $13 a month for 50 credits,[^autoentry-pricing] before tax. The cost depends on how many documents you process and what kind they are." },
      {
        table: {
          caption: "How much does AutoEntry cost?",
          head: ["Plan", "Credits a month", "Price a month", "Invoices with line items it covers"],
          rows: [
            [
              "Bronze",
              "50",
              "$13",
              "25",
            ],
            [
              "Silver",
              "100",
              "$24",
              "50",
            ],
            [
              "Gold",
              "200",
              "$46",
              "100",
            ],
            [
              "Platinum",
              "500",
              "$103",
              "250",
            ],
            [
              "Diamond",
              "1,500",
              "$298",
              "750",
            ],
            [
              "Sapphire",
              "2,500",
              "$469",
              "1,250",
            ],
          ],
        },
      },
      { p: "An invoice uses 1 credit, or 2 with line items. A receipt uses 1, a supplier statement uses 2, and a bank or card statement uses 3 for each page.[^autoentry-credits] Say you handle 100 invoices with line items in a month. That uses 200 credits, which is the whole $46 Gold plan. ScanTrix scans are unlimited on every plan." },
    ],
  },

  monthEnd: {
    heading: "How ScanTrix helps at month end",
    blocks: [
      { p: "Closing the month is a lot of small jobs, and most are waiting on something. ScanTrix puts them in one place." },
      {
        list: [
          "**Bills:** Forward, upload or snap an invoice. ScanTrix reads it, matches the vendor and checks for duplicates. If it isn't sure, the bill waits for you with the reason.",
          "**Bank lines:** Give each line an account, or match it to the bill it paid.",
          "**Missing receipts:** Pick the bank lines with no receipt and ask the right teammate.",
          "**Prepaid costs:** Spread a yearly cost over the months it covers, then post the monthly entries.",
          "**Reimbursements:** Review a claim, approve it, and the bill goes to your books.",
        ],
      },
      { p: "You stay in control. Automatic posting is a switch on each company. You review and close." },
    ],
  },

  competitorBetter: {
    heading: "When AutoEntry may suit you",
    blocks: [
      { p: "AutoEntry may suit you if your books are in Sage or other software that ScanTrix doesn't connect to yet, or if you process only a few documents a month." },
    ],
  },

  otherComparisons: {
    heading: "How AutoEntry compares with other tools",
    blocks: [
      { p: "People often compare AutoEntry with these tools too. Here is the main difference for each one." },
      {
        table: {
          caption: "How AutoEntry compares with other tools",
          head: ["Comparison", "Main difference"],
          rows: [
            [
              "AutoEntry vs Dext",
              "AutoEntry uses monthly credits, with unlimited users.[^autoentry-pricing] Dext's US base plan includes 250 documents a month and 5 users.[^dext-plans]",
            ],
            [
              "AutoEntry vs Hubdoc",
              "AutoEntry can read line items for an extra credit. Hubdoc has unlimited usage[^hubdoc-pricing] and comes with Xero's Early, Growing and Established plans.[^xero-hubdoc-guide]",
            ],
          ],
        },
      },
      { p: "If you use QuickBooks Online or Xero, ScanTrix brings unlimited scans, line by line reading and the month end jobs together in one tool." },
    ],
  },

  faqs: {
    heading: "Common questions",
    items: [
      {
        question: "Is ScanTrix better than AutoEntry?",
        answer: "For month end in QuickBooks Online or Xero, we think so. ScanTrix has unlimited scans on every plan, reads every invoice line by line, and helps with missing receipts and prepaid costs. AutoEntry connects to more accounting software, including Sage.[^autoentry-software]",
      },
      {
        question: "How do AutoEntry credits work?",
        answer: "Each document uses credits from your monthly plan. An invoice uses 1 credit, or 2 with line items. A receipt uses 1, a supplier statement uses 2, and a bank or card statement uses 3 for each page.[^autoentry-credits]",
      },
      {
        question: "Is AutoEntry free with Sage?",
        answer: "Not usually. AutoEntry is a separate subscription,[^autoentry-with-sage] though some Sage 50 bundles may include a monthly allowance of credits. Check your own Sage plan.",
      },
      {
        question: "Does AutoEntry work with QuickBooks and Xero?",
        answer: "Yes. AutoEntry works with QuickBooks Online, QuickBooks Desktop and Xero.[^autoentry-software] ScanTrix works with QuickBooks Online and Xero.",
      },
      {
        question: "How long does AutoEntry take to process documents?",
        answer: "AutoEntry says it processes 80% of invoices, expenses and supplier statements within 10 to 120 minutes.[^autoentry-times] It says large batches can take more than 24 hours.[^autoentry-times]",
      },
      {
        question: "Can I try ScanTrix while I still use AutoEntry?",
        answer: "Yes. Use a few invoices that you haven't put through AutoEntry, so the same bill doesn't post twice.",
      },
    ],
  },

  closing: {
    heading: "Start your next month end with less to chase",
    readNext: "Read next: [ScanTrix vs Dext](/compare/dext), [How to clear a month-end accounts payable backlog](/blog/clear-month-end-accounts-payable-backlog) and [ScanTrix questions and answers](/faq)",
    disclaimer: "*AutoEntry and Sage are trademarks of their owners. ScanTrix is not connected with or endorsed by AutoEntry or Sage.*",
  },
};

export const COMPARISONS: readonly Comparison[] = [
  DEXT,
  HUBDOC,
  AUTOENTRY,
];

export const findComparison = (slug: string) => COMPARISONS.find((c) => c.slug === slug) ?? null;

/** The sources a page cites, each once, in the order the reader meets them.
 *  A source's footnote number is its place in this list, counted from 1. */
export function sourcesOf(c: Comparison): (Source & { key: string })[] {
  const inPageOrder = [
    c.definitions,
    c.sideBySide,
    c.whyChoose,
    c.cost,
    c.monthEnd,
    c.competitorBetter,
    c.otherComparisons,
    c.faqs,
    c.closing,
  ];
  const keys = new Set(Array.from(JSON.stringify(inPageOrder).matchAll(/\[\^([^\]]+)\]/g), (m) => m[1]));
  return Array.from(keys, (key) => {
    const source = SOURCES[key];
    if (!source) throw new Error(`Unknown source "${key}" on /compare/${c.slug}`);
    return { key, ...source };
  });
}

/** Rich text with the markup removed, for structured data. */
export function plainText(text: Rich): string {
  return text
    .replace(/\[\^[^\]]+\]/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/\*(.+?)\*/g, "$1");
}

/** True once the page's questions and answers are real text, not placeholders. */
export const faqIsReady = (c: Comparison) => !JSON.stringify(c.faqs).includes("[Placeholder]");
