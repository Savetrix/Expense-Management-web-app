// OpenAI function-calling schemas for the tools in ./tools.ts. Kept as a
// separate file from the implementations so the "what can the model ask
// for" contract is easy to read/audit on its own — mirrors how
// mcp/mcp-server/src/tools/schemas.ts is split from src/tools/index.ts in
// the sibling project.
import type { ChatCompletionFunctionTool } from "openai/resources/chat/completions";

export const chatToolSchemas: ChatCompletionFunctionTool[] = [
  {
    type: "function",
    function: {
      name: "list_bank_lines",
      description: "Bank lines waiting on the Bank Transactions screen's To review tab (newest 25), with their GL account if one is picked, ScanTrix's suggested GL account and how sure it is. Optional search by payee or description. Use it before post_bank_line or exclude_bank_line.",
      parameters: {"type": "object", "properties": {"search": {"type": "string", "description": "Part of the payee or description, e.g. 'uber'."}}},
    },
  },
  {
    type: "function",
    function: {
      name: "post_bank_line",
      description: "Post one bank line to the accounting software, as the bank screen's Post does: saves its GL account (and vendor / tax code if given) and sends it. Needs a GL account: the line's own, or glAccountId (from list_gl_accounts). Changes the books, so it asks the person to confirm.",
      parameters: {"type": "object", "properties": {"transactionId": {"type": "string", "description": "The line's id from list_bank_lines."}, "glAccountId": {"type": "string", "description": "GL account id from list_gl_accounts, when the line has none or the person picks another."}, "vendorId": {"type": "string", "description": "Vendor id from list_vendors (optional)."}, "taxCodeId": {"type": "string", "description": "Tax code id from list_tax_codes (optional)."}, "confirm": {"type": "boolean", "description": "Always true: the app then asks the person to confirm."}}, "required": ["transactionId", "confirm"]},
    },
  },
  {
    type: "function",
    function: {
      name: "exclude_bank_line",
      description: "Exclude one bank line: it isn't part of the books (a personal or duplicate line). It can be restored on the bank screen. Asks the person to confirm.",
      parameters: {"type": "object", "properties": {"transactionId": {"type": "string", "description": "The line's id from list_bank_lines."}, "confirm": {"type": "boolean", "description": "Always true: the app then asks the person to confirm."}}, "required": ["transactionId", "confirm"]},
    },
  },
  {
    type: "function",
    function: {
      name: "list_reimbursements_to_approve",
      description: "Expense claims and mileage trips sent to the signed-in person for approval, with who, the total and the receipts. Use it before approve_reimbursement or reject_reimbursement.",
      parameters: {"type": "object", "properties": {}},
    },
  },
  {
    type: "function",
    function: {
      name: "approve_reimbursement",
      description: "Approve one expense claim or mileage trip, as the Reimbursements screen's Approve does: the bill goes to the accounting software and it waits to be paid. Asks the person to confirm.",
      parameters: {"type": "object", "properties": {"kind": {"type": "string", "enum": ["claim", "trip"]}, "id": {"type": "string", "description": "The id from list_reimbursements_to_approve."}, "expectedTotal": {"type": "number", "description": "For a claim: the total you showed the person."}, "confirm": {"type": "boolean", "description": "Always true: the app then asks the person to confirm."}}, "required": ["kind", "id", "confirm"]},
    },
  },
  {
    type: "function",
    function: {
      name: "reject_reimbursement",
      description: "Reject one expense claim or mileage trip with a reason the claimant sees. Ask the person for the reason first. Asks the person to confirm.",
      parameters: {"type": "object", "properties": {"kind": {"type": "string", "enum": ["claim", "trip"]}, "id": {"type": "string", "description": "The id from list_reimbursements_to_approve."}, "reason": {"type": "string", "description": "Why, in the person's words."}, "confirm": {"type": "boolean", "description": "Always true: the app then asks the person to confirm."}}, "required": ["kind", "id", "reason", "confirm"]},
    },
  },
  {
    type: "function",
    function: {
      name: "list_prepayments",
      description: "Month-end prepayment schedules: vendor, total, months, dates and expense account. Default: the ones to review; 'all' for every schedule.",
      parameters: {"type": "object", "properties": {"status": {"type": "string", "enum": ["review", "active", "completed", "archived", "all"]}}},
    },
  },
  {
    type: "function",
    function: {
      name: "publish_prepayment",
      description: "Publish one prepayment schedule, as the Month-End screen's Publish does: its monthly journals go to the accounting software. Asks the person to confirm.",
      parameters: {"type": "object", "properties": {"prepaymentId": {"type": "string", "description": "The id from list_prepayments."}, "confirm": {"type": "boolean", "description": "Always true: the app then asks the person to confirm."}}, "required": ["prepaymentId", "confirm"]},
    },
  },
  {
    type: "function",
    function: {
      name: "remove_team_member",
      description: "Remove one person from the active company's team, by email (from list_team_members). Only owners and admins; never the owner or yourself. They lose access at once. Asks the person to confirm.",
      parameters: {"type": "object", "properties": {"email": {"type": "string"}, "confirm": {"type": "boolean", "description": "Always true: the app then asks the person to confirm."}}, "required": ["email", "confirm"]},
    },
  },
  {
    type: "function",
    function: {
      name: "get_pending_summary",
      description:
        "What is waiting for the signed-in person today, per feature: invoices to review, bank lines to post, " +
        "reimbursements waiting for their approval, and month-end schedules to review — only the features their role can use. " +
        "These are the same numbers as the Dashboard's \"Needs your attention\" rows, each with up to 5 of the newest waiting items " +
        "(who or which vendor, a reference, the date and the amount). Use it for \"what's pending?\", \"what needs me today?\", " +
        "and to list bank lines to post, reimbursements waiting for approval or prepayments to review.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "get_my_profile",
      description:
        "Who the signed-in person is: their name, email, their role on the active company, the company's name and accounting software, " +
        "and their own plan (name, status, trial end). Use it for \"what is my name?\", \"what's my role?\", \"which plan am I on?\".",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "list_team_members",
      description:
        "Everyone on the active company's team: name, email, role (owner, admin, accountant, contributor) and whether they accepted the invite. " +
        "Use it for \"who is on my team?\" or before inviting someone, to check they aren't on the team already.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "invite_team_member",
      description:
        "Invite someone to the active company's team by email, with a role. Needs the person's name and email: " +
        "if the user didn't give either one, ask for it in plain words and do not call this tool until you have both. Never invent an email. " +
        "The role is admin, accountant or contributor; if the user didn't say, use accountant and say so in the confirmation.",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "The new team member's name, as the user gave it." },
          email: { type: "string", description: "The new team member's email address, exactly as the user gave it." },
          role: { type: "string", enum: ["admin", "accountant", "contributor"], description: "Their role. Default: accountant." },
          confirm: { type: "boolean", description: "Must be true — this sends an invite email and gives access to the company." },
        },
        required: ["name", "email", "confirm"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_invoices",
      description:
        "List invoices for the signed-in user's currently active company, optionally filtered by status, vendor name, or date range. Use for questions like 'what invoices are pending' or 'show invoices from Acme'.",
      parameters: {
        type: "object",
        properties: {
          status: {
            type: "string",
            enum: ["pending", "manual", "auto", "failed", "processing"],
            description: "Filter by posted status.",
          },
          vendorName: {
            type: "string",
            description: "Case-insensitive substring match against the vendor name on each invoice.",
          },
          fromDate: { type: "string", description: "ISO date (YYYY-MM-DD). Only invoices on/after this date." },
          toDate: { type: "string", description: "ISO date (YYYY-MM-DD). Only invoices on/before this date." },
          limit: { type: "number", description: "Max invoices to return (capped at 20 regardless of this value)." },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_invoice_detail",
      description:
        "Get full details for one specific invoice by its id (as returned from list_invoices). Use when the user asks about one particular invoice.",
      parameters: {
        type: "object",
        properties: {
          invoiceId: { type: "string", description: "The invoice's id, from a prior tool result." },
        },
        required: ["invoiceId"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "summarize_spend",
      description:
        "Compute total spend/counts grouped by vendor, month, or status, already aggregated server-side. ALWAYS use this for any question involving a sum, total, or count of invoices/spend — never add up amounts from list_invoices yourself.",
      parameters: {
        type: "object",
        properties: {
          groupBy: { type: "string", enum: ["vendor", "month", "status"] },
          fromDate: { type: "string", description: "ISO date (YYYY-MM-DD)." },
          toDate: { type: "string", description: "ISO date (YYYY-MM-DD)." },
        },
        required: ["groupBy"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_vendors",
      description: "List vendors for the active company, including their default GL account/tax code. Returns at most 20, plus totalMatched: the full count. Use totalMatched to answer how many there are.",
      parameters: {
        type: "object",
        properties: {
          status: { type: "string", enum: ["active", "inactive"], description: "Defaults to active." },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_gl_accounts",
      description: "List the GL (general ledger) accounts of the active company, optionally only those whose name contains `search`. Returns at most 200, plus totalMatched: the full count. When the person names an account, pass part of that name as search. Use totalMatched to answer how many there are.",
      parameters: { type: "object", properties: { search: { type: "string", description: "Part of the account name, e.g. 'travel'." } } },
    },
  },
  {
    type: "function",
    function: {
      name: "list_tax_codes",
      description: "List the tax codes configured for the active company. Returns at most 20, plus totalMatched: the full count. Use totalMatched to answer how many there are.",
      parameters: { type: "object", properties: {} },
    },
  },
  // ── Write: Invoice ─────────────────────────────────────────────────────
  {
    type: "function",
    function: {
      name: "update_invoice",
      description:
        "Patch extracted fields on a single invoice (vendor, amount, GL account, tax code, dates, description, line items). " +
        "Saves the changes on the invoice. If the invoice is already posted, its bill in the accounting software is changed too. " +
        "Needs the user's confirmation in the app; to post a pending invoice use post_invoice_to_qb. Pass only the fields you want to change. " +
        "invoiceId comes from list_invoices or get_invoice_detail.",
      parameters: {
        type: "object",
        properties: {
          invoiceId: { type: "string", description: "The invoice's id, from a prior tool result." },
          extractedData: {
            type: "object",
            description: "Fields to update. Only include the fields you want to change.",
            properties: {
              vendorName: { type: "string" },
              currency: { type: "string" },
              invoiceNumber: { type: "string" },
              invoiceDate: { type: ["string", "null"] },
              dueDate: { type: ["string", "null"] },
              amountBeforeTax: { type: "number" },
              taxAmount: { type: "number" },
              totalAmount: { type: "number" },
              glAccountId: { type: ["string", "null"] },
              taxCodeId: { type: ["string", "null"] },
              description: { type: ["string", "null"] },
              vendorAddress: { type: ["string", "null"] },
              lineItems: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    description: { type: "string" },
                    quantity: { type: "number" },
                    unitPrice: { type: "number" },
                    amount: { type: "number" },
                    glAccountId: { type: "string" },
                  },
                },
              },
            },
          },
        },
        required: ["invoiceId", "extractedData"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "post_invoice_to_qb",
      description:
        "Post an approved invoice to the connected accounting software (QuickBooks or Xero; sets postedStatus to 'manual'). " +
        "Before calling this, the model MUST describe exactly what it will do and wait for the user to confirm. " +
        "The confirm field MUST be set to true only after the user explicitly agrees — otherwise the tool returns a confirmation-required message. " +
        "invoiceId comes from list_invoices; vendorId comes from list_vendors.",
      parameters: {
        type: "object",
        properties: {
          invoiceId: { type: "string" },
          vendorId: { type: "string" },
          extractedData: {
            type: "object",
            properties: {
              vendorName: { type: "string" },
              currency: { type: "string" },
              invoiceNumber: { type: "string" },
              invoiceDate: { type: ["string", "null"] },
              dueDate: { type: ["string", "null"] },
              amountBeforeTax: { type: "number" },
              taxAmount: { type: "number" },
              totalAmount: { type: "number" },
              glAccountId: { type: ["string", "null"] },
              taxCodeId: { type: ["string", "null"] },
              description: { type: ["string", "null"] },
              vendorAddress: { type: ["string", "null"] },
              lineItems: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    description: { type: "string" },
                    quantity: { type: "number" },
                    unitPrice: { type: "number" },
                    amount: { type: "number" },
                    glAccountId: { type: "string" },
                  },
                },
              },
            },
          },
          confirm: { type: "boolean", description: "Must be true — this action posts to the accounting software and cannot be undone." },
        },
        required: ["invoiceId", "vendorId", "extractedData", "confirm"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "reject_invoice",
      description:
        "Reject an invoice (sets postedStatus to 'failed') with an optional reason. " +
        "Before calling this, the model MUST describe exactly what it will do and wait for the user to confirm. " +
        "The confirm field MUST be set to true only after the user explicitly agrees.",
      parameters: {
        type: "object",
        properties: {
          invoiceId: { type: "string", description: "The invoice's id, from a prior tool result." },
          reason: { type: "string", description: "Why this invoice is being rejected (e.g. 'duplicate', 'bad scan')." },
          confirm: { type: "boolean", description: "Must be true — this action rejects an invoice and cannot be undone." },
        },
        required: ["invoiceId", "confirm"],
      },
    },
  },
  // ── Write: Vendor ──────────────────────────────────────────────────────
  {
    type: "function",
    function: {
      name: "create_vendor",
      description:
        "Create a new vendor in the connected accounting software. Requires display name, currency, AND a default GL account — " +
        "the app's own 'add vendor' form enforces the same rule. " +
        "Call list_gl_accounts first and ask the user which account to use if they didn't already say. " +
        "Tax code, email, phone, and address are optional. " +
        "Writes to the accounting software and needs the user's confirmation in the app.",
      parameters: {
        type: "object",
        properties: {
          displayName: { type: "string" },
          currency: { type: "string", description: "Currency code, e.g. 'USD'." },
          glAccountId: { type: "string", description: "Required default GL account id, from list_gl_accounts." },
          email: { type: "string" },
          phone: { type: "string" },
          address: { type: "string" },
          taxCodeId: { type: "string", description: "Optional default tax code id, from list_tax_codes." },
        },
        required: ["displayName", "currency", "glAccountId"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "update_vendor",
      description:
        "Update an existing vendor's email, phone, address, currency, default GL account, or default tax code. " +
        "Pass only the fields you want to change. vendorId comes from list_vendors. " +
        "Writes to the accounting software and needs the user's confirmation in the app.",
      parameters: {
        type: "object",
        properties: {
          vendorId: { type: "string" },
          displayName: { type: "string" },
          currency: { type: "string" },
          email: { type: "string" },
          phone: { type: "string" },
          address: { type: "string" },
          glAccountId: { type: "string" },
          taxCodeId: { type: "string" },
        },
        required: ["vendorId"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "deactivate_vendor",
      description:
        "Deactivate (soft-delete) a vendor so it no longer appears in active lists. " +
        "Before calling this, the model MUST describe exactly what it will do and wait for the user to confirm. " +
        "The confirm field MUST be set to true only after the user explicitly agrees.",
      parameters: {
        type: "object",
        properties: {
          vendorId: { type: "string", description: "The vendor's id, from a prior tool result." },
          confirm: { type: "boolean", description: "Must be true — this action deactivates a vendor." },
        },
        required: ["vendorId", "confirm"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "reactivate_vendor",
      description:
        "Bring a previously deactivated vendor back as active. vendorId comes from list_vendors with status='inactive'.",
      parameters: {
        type: "object",
        properties: {
          vendorId: { type: "string", description: "The vendor's id, from a prior tool result." },
        },
        required: ["vendorId"],
      },
    },
  },
  // ── Write: GL Account ──────────────────────────────────────────────────
  {
    type: "function",
    function: {
      name: "create_gl_account",
      description:
        "Create a new GL (general ledger) account in the connected accounting software — e.g. a new expense category. " +
        "Pass the account name and account type, and: for QuickBooks optionally an account sub-type; " +
        "for Xero a unique account code (Xero requires one). " +
        "Writes to the accounting software and needs the user's confirmation in the app.",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "The account name, e.g. 'Office Supplies'." },
          accountType: {
            type: "string",
            description: "Account type in the connected software's own terms — QuickBooks e.g. 'Expense', 'Cost of Goods Sold'; Xero e.g. 'EXPENSE', 'OVERHEADS', 'DIRECTCOSTS'.",
          },
          accountSubType: { type: "string", description: "Optional QuickBooks account sub-type, e.g. 'Supplies'. Ignored by Xero." },
          code: { type: "string", description: "Account code, e.g. '429'. Required for Xero, ignored by QuickBooks." },
        },
        required: ["name", "accountType"],
      },
    },
  },
  // ── Write: Sync ────────────────────────────────────────────────────────
  {
    type: "function",
    function: {
      name: "sync_accounts",
      description:
        "Pull the latest GL accounts from the connected accounting software into the app. Use when the user wants to refresh their account list after adding one there directly.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "sync_tax_codes",
      description:
        "Pull the latest tax codes from the connected accounting software into the app. Use when the user wants to refresh their tax code list after adding one there directly.",
      parameters: { type: "object", properties: {} },
    },
  },
];
