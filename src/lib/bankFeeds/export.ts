// Bank lines export (#4, 21 Dec): the rows the screen downloads as CSV or
// Excel, and the email /api/bank-transactions/email-list sends. Pure, so the
// screen, the route and the tests share it.
import { tidyBankText } from "@/lib/bankText";
import { toCsv } from "@/lib/invoiceExport";

export { toCsv };
export const BANK_EMAIL_ROW_CAP = 500;

export interface ExportLine {
  date: string;
  account: string;
  description: string;
  payee: string;
  glAccount: string;
  tax: string;
  /** Signed: money out is negative. */
  amount: number;
  currency: string;
  status: string;
}

// The screen's column names (Saurabh, 21 Dec).
const HEADER = ["Date", "Account", "Description", "Vendor / Customer", "GL account / Match", "Tax", "Amount", "Currency", "Status"];

/** Header plus one row per line, in the order given. */
export function bankExportRows(lines: ExportLine[]): string[][] {
  return [HEADER, ...lines.map((l) => [l.date, l.account, tidyBankText(l.description), l.payee, l.glAccount, l.tax, l.amount.toFixed(2), l.currency, l.status])];
}

// ── Excel ──────────────────────────────────────────────────────────────
// A real .xlsx is a zip of a few XML files. Stored (no compression) keeps this
// small and needs no package; the files are only a few hundred KB at most.

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (bytes: Uint8Array) => {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

function zipStored(files: { name: string; data: string }[]): Uint8Array {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const data = enc.encode(f.data);
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(8, 0, true); // stored
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, name.length, true);
    parts.push(new Uint8Array(local.buffer), name, data);
    const dir = new DataView(new ArrayBuffer(46));
    dir.setUint32(0, 0x02014b50, true);
    dir.setUint16(4, 20, true);
    dir.setUint16(6, 20, true);
    dir.setUint32(16, crc, true);
    dir.setUint32(20, data.length, true);
    dir.setUint32(24, data.length, true);
    dir.setUint16(28, name.length, true);
    dir.setUint32(42, offset, true);
    central.push(new Uint8Array(dir.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const dirSize = central.reduce((n, p) => n + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, dirSize, true);
  end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of all) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const xml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
const col = (i: number) => (i < 26 ? String.fromCharCode(65 + i) : String.fromCharCode(64 + Math.floor(i / 26)) + String.fromCharCode(65 + (i % 26)));

/** One sheet, first row bold-free header; cells that are plain numbers are stored as numbers. */
export function toXlsx(rows: string[][], sheetName = "Bank lines"): Uint8Array {
  const sheetRows = rows
    .map((row, r) => `<row r="${r + 1}">${row.map((cell, c) => (r > 0 && /^-?\d+(\.\d+)?$/.test(cell) ? `<c r="${col(c)}${r + 1}"><v>${cell}</v></c>` : `<c r="${col(c)}${r + 1}" t="inlineStr"><is><t xml:space="preserve">${xml(cell)}</t></is></c>`)).join("")}</row>`)
    .join("");
  return zipStored([
    { name: "[Content_Types].xml", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>` },
    { name: "_rels/.rels", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: "xl/workbook.xml", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${xml(sheetName.slice(0, 31))}" sheetId="1" r:id="rId1"/></sheets></workbook>` },
    { name: "xl/_rels/workbook.xml.rels", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>` },
    { name: "xl/worksheets/sheet1.xml", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows}</sheetData></worksheet>` },
  ]);
}

// ── email ──────────────────────────────────────────────────────────────

/** `rows` is bankExportRows output (header first); the CSV of every row is attached. */
export function bankListEmail(args: { companyName: string; senderName: string; note: string; rows: string[][]; total: number }) {
  const noun = `bank line${args.total === 1 ? "" : "s"}`;
  const intro = `${args.senderName} sent you a list of ${args.total} ${noun} from ${args.companyName}. The list is attached as a CSV file, which opens in Excel or Google Sheets.`;
  const text = [intro, ...(args.note ? ["", `Note: ${args.note}`] : []), "", "ScanTrix"].join("\n");
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
  const html = `<p>${esc(intro)}</p>${args.note ? `<p>Note: ${esc(args.note)}</p>` : ""}`;
  return { subject: `${args.total} ${noun} from ${args.companyName}`, text, html, csv: "﻿" + toCsv(args.rows) };
}
