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
  [/rbl bank|\brbl\b/i, "RBL"],
  [/american express|amex/i, "Amex"],
  [/standard chartered/i, "Standard Chartered"],
  [/hsbc/i, "HSBC"],
  [/one ?card/i, "OneCard"],
];

const IFSC_BANK: Record<string, string> = { SBIN: "SBI", ICIC: "ICICI", HDFC: "HDFC", UTIB: "Axis", IDFB: "IDFC FIRST", KKBK: "Kotak", BARB: "Bank of Baroda", PUNB: "PNB", CNRB: "Canara", UBIN: "Union Bank", YESB: "YES Bank", INDB: "IndusInd", FDRL: "Federal", RATN: "RBL", MAHB: "Bank of Maharashtra", BKID: "Bank of India", AUBL: "AU Bank" };

/** The statement's own bank: its IFSC, else the bank named first (file name, then the header). */
function bankOf(name: string, text: string, kind: DocKind): string | null {
  const ifsc = text.match(/\bIFSC(?:\s*code)?\s*[:\-]?\s*([A-Z]{4})0[A-Z0-9]{6}\b/i);
  if (kind === "bank" && ifsc && IFSC_BANK[ifsc[1].toUpperCase()]) return IFSC_BANK[ifsc[1].toUpperCase()];
  // Narration mentions other banks (NEFT from HDFC...), so the earliest mention wins, not the first in the list.
  const src = name.replace(/[_\-.]+/g, " ") + "\n" + text;
  let best: { at: number; bank: string } | null = null;
  for (const [re, bank] of BANKS) {
    const at = src.search(re);
    if (at >= 0 && (!best || at < best.at)) best = { at, bank };
  }
  return best?.bank ?? null;
}

// "485498XXXXXX6216", "XXXX XXXX XXXX XX94", "XXXX 6978": groups after the first are 4 wide.
const MASKED_CARD = /\b[X*\d]{4,19}(?: [X*\d]{4}){0,3}\b/gi;
/** Visible last digits of the statement's own card or account number. */
function accountDigits(text: string, kind: DocKind): string {
  const lines = text.split("\n");
  const tail = (tok: string) => (tok.match(/(\d{2,4})\s*$/)?.[1] ?? "");
  if (kind === "credit_card") {
    const masked = (l: string) => (l.match(MASKED_CARD) || []).find((m) => /[X*]/i.test(m) && /\d{2}$/.test(m)) ?? null;
    for (let i = 0; i < lines.length; i++) {
      if (!/card\s*(no\.?|number)/i.test(lines[i])) continue;
      for (const l of [lines[i].replace(/^.*card\s*(no\.?|number)\s*:?/i, ""), lines[i + 1] ?? "", lines[i + 2] ?? ""]) {
        const m = masked(l);
        if (m && m.replace(/\s/g, "").length >= 8) return tail(m);
      }
    }
    for (const l of lines) {
      const m = l.match(/\b\d{4}[X*]{6,8}\d{4}\b/i);
      if (m) return tail(m[0]);
    }
    return "";
  }
  const skip = /customer|ckyc|\bppf\b|relationship|\bpan\b|mobile|cust\s*id|crn/i;
  const found = lines.filter((l) => !skip.test(l)).map((l) => ({ l, m: l.match(/\b[X*]{3,}\d{3,6}\b/i) })).filter((x) => x.m);
  const pick = found.find((x) => /statement of transactions|savings|saving account|current account|a\/c|account\s*(no|number)/i.test(x.l)) ?? found[0];
  if (pick) return pick.m![0].slice(-4);
  const m = text.match(/(?:a\/c|account)\s*(?:number|no\.?|#)?\s*[:\-]?\s*(\d[\d\s-]{6,20}\d)/i);
  return m ? m[1].replace(/\D/g, "").slice(-4) : "";
}

export function identifyDocument(name: string, text: string, owner: Owner = {}): { kind: DocKind; account: string | null; bank: string | null; entity: Entity } {
  const src = (name + "\n" + text).toLowerCase();
  // Count distinct signals: a bank statement can say "debit/credit card number" in a notice.
  const score = (res: RegExp[]) => res.filter((re) => re.test(src)).length;
  const cardScore = score([/minimum\s*(amount|payment)?\s*due|min\.?\s*amt\.?\s*due/, /total\s*(amount|payment)?\s*due/, /payment\s*due\s*date/, /(total|available)\s*credit\s*limit|credit\s*limit/, /credit\s*card\s*(statement|no|number)|card\s*statement/, /reward\s*points?/]);
  const bankScore = score([/\bifsc\b/, /savings?\s*(bank\s*)?(account|a\/c)|current\s*(account|a\/c)/, /statement\s*of\s*(account|transactions)|account\s*statement|bank\s*statement/, /opening\s*balance|\bb\/f\b|brought\s*forward/, /withdrawals?\b|deposits?\b/, /closing\s*balance|available\s*balance/]);
  const card = cardScore >= 2 && cardScore > bankScore;
  const bank = bankScore >= 2 || (bankScore >= 1 && !card);
  const invoice = /tax\s*invoice|bill\s*of\s*supply|invoice\s*(no|number|#|date)|\bgstin\b.*\b(hsn|sac)\b|commission\s*invoice/.test(src);
  // A statement may mention "invoice" in narration, so statement signals win when strong.
  const kind: DocKind = card ? "credit_card" : bank && !(invoice && !/balance/.test(src)) ? "bank" : invoice ? "invoice" : bank ? "bank" : "other";

  const bankName = bankOf(name, text, kind);
  const last4 = kind === "bank" || kind === "credit_card" ? accountDigits(text, kind) : "";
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
