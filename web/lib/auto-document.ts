// Identifies what an uploaded document is, which account it belongs to and which book.
import type { DocKind, Entity } from "./types";
import { GSTIN_RE, type Owner } from "./auto-invoice";

const BANKS: [RegExp, string][] = [
  [/hdfc/i, "HDFC"],
  [/icici/i, "ICICI"],
  [/axis/i, "Axis"],
  [/state bank|\bsbi\b/i, "SBI"],
  [/idfc/i, "IDFC FIRST"],
  [/federal bank/i, "Federal"],
  [/kotak/i, "Kotak"],
  [/bank of baroda|\bbob\b/i, "Bank of Baroda"],
  [/bank of maharashtra/i, "Bank of Maharashtra"],
  [/indusind/i, "IndusInd"],
  [/yes bank/i, "YES Bank"],
  [/punjab national|\bpnb\b/i, "PNB"],
  [/canara/i, "Canara"],
  [/union bank/i, "Union Bank"],
  [/bank of india/i, "Bank of India"],
  [/au small finance|\bau bank/i, "AU Bank"],
  [/rbl bank/i, "RBL"],
  [/american express|amex/i, "Amex"],
  [/standard chartered/i, "Standard Chartered"],
  [/hsbc/i, "HSBC"],
  [/one ?card/i, "OneCard"],
];

export function identifyDocument(name: string, text: string, owner: Owner = {}): { kind: DocKind; account: string | null; bank: string | null; entity: Entity } {
  const src = (name + "\n" + text).toLowerCase();
  const card = /credit\s*card|card\s*statement|minimum\s*(amount\s*)?due|total\s*amount\s*due|card\s*number|payment\s*due\s*date/.test(src);
  const bank = /statement\s*of\s*account|account\s*statement|bank\s*statement|opening\s*balance|closing\s*balance|withdrawal|deposit|\bifsc\b|account\s*(no|number)/.test(src);
  const invoice = /tax\s*invoice|bill\s*of\s*supply|invoice\s*(no|number|#|date)|\bgstin\b.*\b(hsn|sac)\b|commission\s*invoice/.test(src);
  // A statement may mention "invoice" in narration, so statement signals win when strong.
  const kind: DocKind = card && !/statement\s*of\s*account/.test(src) ? "credit_card" : bank && !(invoice && !/balance/.test(src)) ? "bank" : invoice ? "invoice" : bank ? "bank" : "other";

  const bankName = BANKS.find(([re]) => re.test(src))?.[1] ?? null;
  const m = text.match(/(?:a\/c|account|card)\s*(?:number|no\.?|#)?\s*[:\-]?\s*([\dXx*][\dXx*\s-]{3,25}\d)/i);
  const digits = m?.[1]?.replace(/\D/g, "") || "";
  const last4 = digits.length >= 4 ? digits.slice(-4) : "";
  const fallback = name.replace(/\.[a-z0-9]+$/i, "").replace(/[_\-]+/g, " ").slice(0, 30);
  const account = kind === "bank" || kind === "credit_card" ? [bankName || fallback, kind === "credit_card" ? "Card" : null, last4 ? "•" + last4 : null].filter(Boolean).join(" ") : null;

  // Book: business when the document carries the owner's business name/GSTIN, or says current account.
  const ownGstin = (owner.gstin || "").toUpperCase();
  const gstins = (text.toUpperCase().match(GSTIN_RE) || []) as string[];
  const ownName = (owner.business_name || "").toLowerCase().trim();
  const businessHit = (!!ownGstin && gstins.includes(ownGstin)) || (ownName.length >= 3 && src.includes(ownName)) || /\bcurrent\s*account\b|\bca\s*account\b/.test(src);
  const personalHit = /\bsavings\s*(bank\s*)?account\b|\bsb\s*account\b/.test(src);
  const entity: Entity = kind === "invoice" ? "business" : businessHit && !personalHit ? "business" : personalHit && !businessHit ? "personal" : "unassigned";
  return { kind, account, bank: bankName, entity };
}

export async function tabularPreview(file: File) {
  if (file.name.toLowerCase().endsWith(".csv")) return await file.slice(0, 8192).text();
  const { default: ExcelJS } = await import("exceljs");
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(new Uint8Array(await file.arrayBuffer()) as never);
  return book.worksheets
    .slice(0, 2)
    .map((s) => Array.from({ length: Math.min(20, s.rowCount) }, (_, i) => String(s.getRow(i + 1).values)).join("\n"))
    .join("\n");
}
