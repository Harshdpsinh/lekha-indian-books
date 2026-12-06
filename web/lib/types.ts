export type Entity = "personal" | "business" | "unassigned";
export type DocKind = "bank" | "credit_card" | "invoice" | "other";

export type Transaction = {
  id: string;
  user_id?: string;
  fingerprint: string;
  account_label: string;
  account_kind?: "bank" | "credit_card";
  entity: Entity;
  txn_date: string;
  description: string;
  amount_paise: number;
  direction: "credit" | "debit";
  category: string;
  reference: string | null;
  source_document_id: string | null;
  reviewed: boolean;
  /** Settles this invoice (receipt for a sale, payment for a purchase). */
  invoice_id?: string | null;
  /** TDS deducted by the payer when this receipt settles a sale invoice. */
  tds_paise?: number;
  balance_paise?: number | null;
};

export type Invoice = {
  id: string;
  user_id?: string;
  entity: Entity;
  kind: "sale" | "purchase";
  invoice_date: string;
  invoice_no: string;
  party: string;
  gstin: string | null;
  taxable_paise: number;
  cgst_paise: number;
  sgst_paise: number;
  igst_paise: number;
  total_paise: number;
  category?: string;
  commission?: boolean;
  itc_status: "review" | "eligible" | "ineligible" | string;
  source_document_id?: string | null;
  notes: string | null;
  amount_received_paise?: number;
};

export type Doc = {
  id: string;
  user_id?: string;
  name: string;
  storage_path: string;
  kind: DocKind | string;
  /** Upload period chosen in the Upload section, YYYY-MM. */
  month: string;
  size_bytes: number;
  status: "imported" | "needs-review" | "stored" | "pending" | string;
  error: string | null;
  created_at: string;
  file_hash?: string;
  account_label?: string | null;
  entity?: Entity;
  rows?: number;
  opening_paise?: number | null;
  closing_paise?: number | null;
  issues?: string[];
};

export type JournalLine = { account: string; debit_paise: number; credit_paise: number };
export type Journal = {
  id: string;
  user_id?: string;
  entity: Entity;
  date: string;
  memo: string;
  lines: JournalLine[];
  reversal_of?: string | null;
  created_at?: string;
};

export type Settings = {
  id: string;
  business_name: string;
  gstin: string;
  personal_name: string;
  /** Months (YYYY-MM) locked against changes. */
  closed_months?: string[];
  /** Learned categorisation: first meaningful word of a description -> category. */
  learned?: Record<string, string>;
  /** Owner-defined income/expense categories. */
  custom_categories?: { name: string; group: "Income" | "Expense" }[];
};

export const money = (n: number) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 }).format((n || 0) / 100);
export const money0 = (n: number) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format((n || 0) / 100);

/** Parse "1,23,456.78", "₹ 90", "(1,200.00)" or "-12" into integer paise. NaN when not a number. */
export const paisa = (input: unknown): number => {
  if (typeof input === "number") return Math.round(input * 100);
  let s = String(input ?? "").trim();
  if (!s) return 0;
  let neg = false;
  if (/^\(.*\)$/.test(s)) {
    neg = true;
    s = s.slice(1, -1);
  }
  s = s.replace(/[,₹\s]|INR|Rs\.?/gi, "");
  if (s.startsWith("-")) {
    neg = !neg;
    s = s.slice(1);
  }
  if (!/^\d*\.?\d*$/.test(s) || s === "" || s === ".") return NaN;
  const v = Math.round(Number(s) * 100);
  return neg ? -v : v;
};

export const monthLabel = (m: string) => {
  const [y, mo] = m.split("-").map(Number);
  return new Date(Date.UTC(y, mo - 1, 1)).toLocaleString("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });
};

/** Indian financial year label for a date: 2026-05-01 -> "2026-27". */
export const fyOf = (date: string) => {
  const y = Number(date.slice(0, 4)),
    m = Number(date.slice(5, 7));
  const start = m >= 4 ? y : y - 1;
  return `${start}-${String(start + 1).slice(2)}`;
};
export const fyRange = (fy: string) => {
  const start = Number(fy.slice(0, 4));
  return { from: `${start}-04-01`, to: `${start + 1}-03-31` };
};
