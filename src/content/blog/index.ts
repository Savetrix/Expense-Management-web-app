// The blog's post registry.
//
// To publish a post: copy an existing file in this folder, rename it to the new
// slug, edit it, and add one import + one array entry below. The order here
// only breaks ties between posts published on the same day; the blog sorts by
// date. The test suite fails if a file in this folder is not registered here.
//
// Writing rules live in src/lib/blog.ts (validatePostSource) and are enforced at
// build time. Product claims must match the code — see SEO-AUDIT.md §3.
import type { BlogPostSource } from "@/lib/blog";

import { post as stateOfDocumentCapture2026 } from "./2026-state-of-document-capture-and-data-extraction";
import { post as accountingAutomationTools2027 } from "./accounting-automation-tools-2027";
import { post as clearMonthEndAccountsPayableBacklog } from "./clear-month-end-accounts-payable-backlog";
import { post as documentCaptureIsChanging } from "./document-capture-is-changing-what-modern-teams-should-expect-next";
import { post as enterBillsIntoQuickBooksOnlineFaster } from "./enter-bills-into-quickbooks-online-faster";
import { post as forwardSupplierInvoicesToQuickBooksByEmail } from "./forward-supplier-invoices-to-quickbooks-by-email";
import { post as reduceManualDataEntryPlaybook } from "./reduce-manual-data-entry-playbook";
import { post as yearEndCloseChecklist } from "./year-end-close-checklist";

export const POST_SOURCES: readonly BlogPostSource[] = [
  yearEndCloseChecklist,
  accountingAutomationTools2027,
  reduceManualDataEntryPlaybook,
  documentCaptureIsChanging,
  stateOfDocumentCapture2026,
  enterBillsIntoQuickBooksOnlineFaster,
  clearMonthEndAccountsPayableBacklog,
  forwardSupplierInvoicesToQuickBooksByEmail,
];
