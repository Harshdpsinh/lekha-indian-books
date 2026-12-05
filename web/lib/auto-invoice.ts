// Reads common Indian GST invoice layouts from PDF text.
// Anything that does not add up is returned with issues so it lands in review.
import { paisa } from "./types";

export type ParsedInvoice = {
  kind: "sale" | "purchase";
  invoice_no: string;
  invoice_date: string;
  party: string;
  gstin: string | null;
  taxable_paise: number;
  cgst_paise: number;
  sgst_paise: number;
  igst_paise: number;
  total_paise: number;
  commission: boolean;
  issues: string[];
};

export type Owner = { business_name?: string; gstin?: string };

export const GSTIN_RE = /\b\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9]\b/g;
const MONTHS: Record<string, string> = { jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06", jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12" };

export function parseDate(raw: string): string | null {
  const t = raw.trim();
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  let y: number, mo: string, d: string;
  if (m) [y, mo, d] = [Number(m[1]), m[2], m[3]];
  else if ((m = t.match(/^(\d{1,2})[\/.\- ](\d{1,2})[\/.\- ](\d{2,4})$/))) [d, mo, y] = [m[1], m[2], Number(m[3])];
  else if ((m = t.match(/^(\d{1,2})(?:st|nd|rd|th)?[\/.\- ]?([A-Za-z]{3,9})[,\/.\- ]+(\d{2,4})$/))) {
    const k = MONTHS[m[2].slice(0, 3).toLowerCase()];
    if (!k) return null;
    [d, mo, y] = [m[1], k, Number(m[3])];
  } else if ((m = t.match(/^([A-Za-z]{3,9})[ .]+(\d{1,2}),?\s+(\d{4})$/))) {
    const k = MONTHS[m[1].slice(0, 3).toLowerCase()];
    if (!k) return null;
    [d, mo, y] = [m[2], k, Number(m[3])];
  } else return null;
  if (y < 100) y += 2000;
  const iso = `${y}-${mo.padStart(2, "0")}-${d.padStart(2, "0")}`;
  const dt = new Date(iso + "T00:00:00Z");
  return !Number.isNaN(dt.getTime()) && dt.toISOString().slice(0, 10) === iso ? iso : null;
}

const DATE_TOKEN = /(\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[\/.\-]\d{1,2}[\/.\-]\d{2,4}|\d{1,2}(?:st|nd|rd|th)?[\/.\- ]?[A-Za-z]{3,9}[,\/.\- ]+\d{2,4}|[A-Za-z]{3,9}[ .]+\d{1,2},?\s+\d{4})/;
// Money: 1,23,456.78 / 1234.5 / 90 — but not percentages, years in dates or GSTIN digits.
const MONEY = /(?<![\d%A-Za-z\/.-])(?:₹|Rs\.?|INR)?\s*(\d{1,3}(?:,\d{2,3})+(?:\.\d{1,2})?|\d+\.\d{1,2}|\d+)(?![\d%\/-])(?!\s*%)/g;

function moneyOn(line: string): number[] {
  const out: number[] = [];
  for (const m of line.matchAll(MONEY)) {
    const v = paisa(m[1]);
    if (Number.isFinite(v)) out.push(v);
  }
  return out;
}

export function extractInvoice(text: string, owner: Owner = {}): ParsedInvoice | null {
  const lines = text
    .split(/\n/)
    .map((x) => x.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const all = lines.join("\n");
  if (!/invoice|bill of supply|tax invoice|\bbill\b/i.test(all)) return null;
  const issues: string[] = [];

  // Amount for the first matching label; takes the last money figure on that line (or the next line).
  const amount = (labels: RegExp[], exclude?: RegExp): number | null => {
    for (const re of labels) {
      for (let i = lines.length - 1; i >= 0; i--) {
        const l = lines[i];
        if (!re.test(l) || (exclude && exclude.test(l))) continue;
        const after = l.slice(l.search(re));
        const nums = moneyOn(after.replace(re, " ")).filter((v) => v >= 0);
        if (nums.length) return nums[nums.length - 1];
        const next = moneyOn(lines[i + 1] || "");
        if (next.length) return next[next.length - 1];
      }
    }
    return null;
  };
  const field = (re: RegExp): string => {
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(re);
      if (m) return (m[1] || lines[i + 1] || "").trim();
    }
    return "";
  };

  let invoiceNo = field(/(?:invoice|inv|bill)\s*(?:no|number|#|num)\.?\s*[:\-]?\s*([A-Z0-9][A-Z0-9\/\-_.]{0,30})?/i);
  invoiceNo = invoiceNo.split(/\s/)[0].replace(/[.,:]$/, "");
  if (/^(date|dated)$/i.test(invoiceNo)) invoiceNo = "";
  let dateText = field(new RegExp(String.raw`(?:invoice|inv|bill)?\s*date[d]?\s*[:\-]?\s*` + DATE_TOKEN.source, "i"));
  let date = parseDate(dateText);
  if (!date) {
    const any = all.match(new RegExp(DATE_TOKEN.source, "g")) || [];
    date = any.map(parseDate).find((d): d is string => !!d) || null;
  }

  const ownGstin = (owner.gstin || "").toUpperCase().trim();
  const gstins = [...new Set((all.toUpperCase().match(GSTIN_RE) || []) as string[])];
  const ownName = (owner.business_name || "").trim();
  const ownNameRe = ownName.length >= 3 ? new RegExp(ownName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+"), "i") : null;

  let kind: "sale" | "purchase" | null = null;
  if (/\b(sales invoice|outward)\b/i.test(all)) kind = "sale";
  else if (/\b(purchase invoice|inward|purchase bill)\b/i.test(all)) kind = "purchase";
  else if (ownGstin && gstins.length) kind = gstins[0] === ownGstin ? "sale" : gstins.includes(ownGstin) ? "purchase" : null;
  if (!kind && ownNameRe) {
    const head = lines.slice(0, 8).join(" ");
    const billTo = all.search(/bill(ed)? to|buyer|customer|recipient|ship to/i);
    const at = all.search(ownNameRe);
    kind = ownNameRe.test(head) && (billTo < 0 || at < billTo) ? "sale" : at >= 0 ? "purchase" : null;
  }
  if (!kind) {
    kind = "purchase";
    issues.push("Could not tell if this is a sale or purchase (add your business name/GSTIN in Settings).");
  }

  const otherGstin = gstins.find((g) => g !== ownGstin) || null;
  let party = "";
  if (kind === "sale") party = field(/(?:bill(?:ed)?\s*to|buyer|customer|recipient|details of receiver)\s*[:\-]?\s*(.*)$/i);
  else party = field(/(?:supplier|seller|sold\s*by|issued\s*by|from|vendor)\s*(?:name)?\s*[:\-]\s*(.*)$/i);
  if (!party && kind === "purchase") party = lines.find((l) => /[A-Za-z]{3}/.test(l) && !/invoice|tax|original|duplicate|gstin|page/i.test(l)) || "";
  if (!party && kind === "sale") {
    const i = lines.findIndex((l) => /bill(ed)? to|buyer|customer/i.test(l));
    party = i >= 0 ? lines[i + 1] || "" : "";
  }
  party = party.replace(GSTIN_RE, "").replace(/gstin.*$/i, "").replace(/[:,\-]+$/, "").trim().slice(0, 80);
  const payer = field(/^(?:amc|payer|counterparty)\s*[:\-]\s*(.+)$/i);
  if (payer) party = payer;
  if (!party) {
    party = otherGstin || "Unknown party";
    issues.push("Party name not found.");
  }

  const cgst = amount([/\bcgst\b(?:\s*amount)?/i, /central tax/i], /rate\s*$/i) ?? 0;
  const sgst = amount([/\b(?:sgst|utgst)\b(?:\s*amount)?/i, /state tax|ut tax/i]) ?? 0;
  const igst = amount([/\bigst\b(?:\s*amount)?/i, /integrated tax/i]) ?? 0;
  let total = amount([/grand\s*total/i, /invoice\s*(?:total|value|amount)/i, /total\s*invoice\s*value/i, /(?:net|total)\s*amount\s*payable/i, /amount\s*payable/i, /total\s*amount/i, /^total\b/i]);
  let taxable = amount([/taxable\s*(?:value|amount)/i, /(?:sub\s*total|subtotal)/i, /amount\s*before\s*tax/i, /assessable\s*value/i, /\bnet\s*amount\b/i]);
  const tax = cgst + sgst + igst;
  if (taxable === null && total !== null) taxable = total - tax;
  if (total === null && taxable !== null) total = taxable + tax;
  if (taxable === null || total === null || total <= 0) return invoiceNo || date ? { kind, invoice_no: invoiceNo || "UNKNOWN", invoice_date: date || new Date().toISOString().slice(0, 10), party, gstin: otherGstin, taxable_paise: 0, cgst_paise: 0, sgst_paise: 0, igst_paise: 0, total_paise: 0, commission: false, issues: [...issues, "Amounts not found — enter them manually."] } : null;
  if (Math.abs(taxable + tax - total) > 100) issues.push(`Taxable + GST (${(taxable + tax) / 100}) does not equal total (${total / 100}).`);
  if (!invoiceNo) issues.push("Invoice number not found.");
  if (!date) issues.push("Invoice date not found.");
  if (cgst !== sgst) issues.push("CGST and SGST differ — check the tax split.");
  if (!tax) issues.push("No GST found on this invoice.");

  return {
    kind,
    invoice_no: invoiceNo || "UNKNOWN",
    invoice_date: date || new Date().toISOString().slice(0, 10),
    party,
    gstin: otherGstin,
    taxable_paise: taxable,
    cgst_paise: cgst,
    sgst_paise: sgst,
    igst_paise: igst,
    total_paise: total,
    commission: kind === "sale" && /\b(brokerage|commission)\b/i.test(all),
    issues,
  };
}
