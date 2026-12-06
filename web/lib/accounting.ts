// Automatic double-entry bookkeeping.
//
// Every transaction, invoice and opening balance is turned into a balanced
// journal (integer paise). Manual journals are added as-is. All reports are
// derived from these journals, so Trial Balance always balances.
import { categoryAccount, categoryDef } from "./categories";
import type { Doc, Entity, Invoice, Journal, JournalLine, Transaction } from "./types";

export type AccountType = "asset" | "liability" | "equity" | "income" | "expense";
export type Posting = Journal & { source: "transaction" | "invoice" | "opening" | "manual"; source_id: string };

export const ACC = {
  receivable: "asset:Trade receivables (debtors)",
  payable: "liability:Trade payables (creditors)",
  tdsReceivable: "asset:TDS receivable",
  gstInput: (t: "CGST" | "SGST" | "IGST") => `asset:GST input credit — ${t}`,
  gstOutput: (t: "CGST" | "SGST" | "IGST") => `liability:GST output — ${t}`,
  gstPayable: "liability:GST payable",
  openingEquity: "equity:Opening balances",
  roundOff: "expense:Round off",
  suspense: "asset:Suspense (to review)",
};

export const accountType = (account: string) => account.split(":")[0] as AccountType;
export const accountName = (account: string) => account.slice(account.indexOf(":") + 1);
export const sourceAccount = (label: string, kind?: string) =>
  kind === "credit_card" ? `liability:Credit card · ${label}` : `asset:Bank · ${label}`;

const line = (account: string, debit: number, credit: number): JournalLine => ({ account, debit_paise: debit, credit_paise: credit });

function txnPosting(t: Transaction, invoice: Invoice | undefined): Posting | null {
  const amount = Math.round(t.amount_paise);
  if (!amount || amount < 0) return null;
  const src = sourceAccount(t.account_label, t.account_kind);
  const base = { id: "t-" + t.id, entity: t.entity, date: t.txn_date, source: "transaction" as const, source_id: t.id };
  // Linked to an invoice: settle the receivable / payable instead of booking income twice.
  if (invoice && invoice.kind === "sale" && t.direction === "credit") {
    const tds = Math.max(0, Math.round(t.tds_paise || 0));
    const lines = [line(src, amount, 0)];
    if (tds) lines.push(line(ACC.tdsReceivable, tds, 0));
    lines.push(line(ACC.receivable, 0, amount + tds));
    return { ...base, memo: `Receipt for invoice ${invoice.invoice_no} — ${invoice.party}`, lines };
  }
  if (invoice && invoice.kind === "purchase" && t.direction === "debit") {
    return { ...base, memo: `Payment for bill ${invoice.invoice_no} — ${invoice.party}`, lines: [line(ACC.payable, amount, 0), line(src, 0, amount)] };
  }
  const other = categoryAccount(t.category);
  // Money in (bank credit / card refund or payment) → debit the bank/card; money out → credit it.
  const lines = t.direction === "credit" ? [line(src, amount, 0), line(other, 0, amount)] : [line(other, amount, 0), line(src, 0, amount)];
  return { ...base, memo: t.description, lines };
}

export function invoicePosting(inv: Invoice): Posting {
  const taxable = Math.round(inv.taxable_paise || 0);
  const taxes: ["CGST" | "SGST" | "IGST", number][] = [
    ["CGST", Math.round(inv.cgst_paise || 0)],
    ["SGST", Math.round(inv.sgst_paise || 0)],
    ["IGST", Math.round(inv.igst_paise || 0)],
  ];
  const tax = taxes.reduce((a, [, v]) => a + v, 0);
  const total = Math.round(inv.total_paise || taxable + tax);
  const diff = total - taxable - tax; // round-off on the invoice
  const lines: JournalLine[] = [];
  const base = { id: "i-" + inv.id, entity: inv.entity, date: inv.invoice_date, source: "invoice" as const, source_id: inv.id };
  if (inv.kind === "sale") {
    const income = categoryAccount(inv.category || (inv.commission ? "Commission income" : "Sales"));
    lines.push(line(ACC.receivable, total, 0));
    if (taxable) lines.push(line(income, 0, taxable));
    for (const [t, v] of taxes) if (v) lines.push(line(ACC.gstOutput(t), 0, v));
    if (diff > 0) lines.push(line(ACC.roundOff, 0, diff));
    if (diff < 0) lines.push(line(ACC.roundOff, -diff, 0));
    return { ...base, memo: `Sales invoice ${inv.invoice_no} — ${inv.party}`, lines };
  }
  const expense = categoryAccount(inv.category || "Purchases");
  const claimable = inv.itc_status !== "ineligible";
  if (taxable) lines.push(line(expense, taxable + (claimable ? 0 : tax), 0));
  else if (!claimable && tax) lines.push(line(expense, tax, 0));
  if (claimable) for (const [t, v] of taxes) if (v) lines.push(line(ACC.gstInput(t), v, 0));
  if (diff > 0) lines.push(line(ACC.roundOff, diff, 0));
  if (diff < 0) lines.push(line(ACC.roundOff, 0, -diff));
  lines.push(line(ACC.payable, 0, total));
  return { ...base, memo: `Purchase bill ${inv.invoice_no} — ${inv.party}`, lines };
}

/** Opening balance from the earliest statement of each account (if printed). */
function openingPostings(docs: Doc[], txns: Transaction[]): Posting[] {
  const byAccount = new Map<string, Doc>();
  const firstDate = new Map<string, string>();
  for (const t of txns) {
    const d = firstDate.get(t.account_label);
    if (!d || t.txn_date < d) firstDate.set(t.account_label, t.txn_date);
  }
  for (const d of docs) {
    if (!d.account_label || d.opening_paise == null || !Number.isFinite(d.opening_paise)) continue;
    const prev = byAccount.get(d.account_label);
    if (!prev || (prev.month || "") > (d.month || "")) byAccount.set(d.account_label, d);
  }
  const out: Posting[] = [];
  for (const [label, d] of byAccount) {
    const amount = Math.round(d.opening_paise!);
    if (!amount) continue;
    const kind = d.kind === "credit_card" ? "credit_card" : "bank";
    const src = sourceAccount(label, kind);
    const date = firstDate.get(label) || (d.month ? d.month + "-01" : "1970-01-01");
    // Bank: positive opening = money in the bank (debit). Card: positive = amount owed (credit).
    const debitSource = kind === "bank" ? amount > 0 : amount < 0;
    const abs = Math.abs(amount);
    out.push({
      id: "o-" + d.id,
      entity: d.entity || "unassigned",
      date,
      memo: `Opening balance — ${label}`,
      lines: debitSource ? [line(src, abs, 0), line(ACC.openingEquity, 0, abs)] : [line(ACC.openingEquity, abs, 0), line(src, 0, abs)],
      source: "opening",
      source_id: d.id,
    });
  }
  return out;
}

export function buildPostings(data: { transactions: Transaction[]; invoices: Invoice[]; documents: Doc[]; journals: Journal[] }): Posting[] {
  const invoices = new Map(data.invoices.map((i) => [i.id, i]));
  const out: Posting[] = [];
  out.push(...openingPostings(data.documents, data.transactions));
  for (const inv of data.invoices) out.push(invoicePosting(inv));
  for (const t of data.transactions) {
    const p = txnPosting(t, t.invoice_id ? invoices.get(t.invoice_id) : undefined);
    if (p) out.push(p);
  }
  for (const j of data.journals) out.push({ ...j, source: "manual", source_id: j.id });
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
}

export const isBalanced = (j: { lines: JournalLine[] }) =>
  j.lines.reduce((a, l) => a + l.debit_paise - l.credit_paise, 0) === 0 &&
  j.lines.every((l) => Number.isSafeInteger(l.debit_paise) && Number.isSafeInteger(l.credit_paise) && l.debit_paise >= 0 && l.credit_paise >= 0);

export type Filter = { from?: string; to?: string; entity?: Entity | "all" };
const inEntity = (p: Posting, f: Filter) => !f.entity || f.entity === "all" || p.entity === f.entity;
export const inRange = (p: { date: string }, f: Filter) => (!f.from || p.date >= f.from) && (!f.to || p.date <= f.to);

export type AccountBalance = { account: string; type: AccountType; name: string; debit: number; credit: number; balance: number };

/** Balance is natural-sign: debit-positive for assets/expenses, credit-positive for the rest. */
export function trialBalance(postings: Posting[], f: Filter): AccountBalance[] {
  const map = new Map<string, AccountBalance>();
  for (const p of postings) {
    if (!inEntity(p, f) || !inRange(p, f)) continue;
    for (const l of p.lines) {
      let a = map.get(l.account);
      if (!a) {
        a = { account: l.account, type: accountType(l.account), name: accountName(l.account), debit: 0, credit: 0, balance: 0 };
        map.set(l.account, a);
      }
      a.debit += l.debit_paise;
      a.credit += l.credit_paise;
    }
  }
  const order: AccountType[] = ["asset", "liability", "equity", "income", "expense"];
  return [...map.values()]
    .map((a) => ({ ...a, balance: a.type === "asset" || a.type === "expense" ? a.debit - a.credit : a.credit - a.debit }))
    .filter((a) => a.debit || a.credit)
    .sort((x, y) => order.indexOf(x.type) - order.indexOf(y.type) || x.name.localeCompare(y.name));
}

export function profitAndLoss(postings: Posting[], f: Filter) {
  const tb = trialBalance(postings, f);
  const income = tb.filter((a) => a.type === "income");
  const expense = tb.filter((a) => a.type === "expense");
  const tax = expense.filter((a) => a.name === "Income tax");
  const opex = expense.filter((a) => a.name !== "Income tax");
  const totalIncome = income.reduce((s, a) => s + a.balance, 0);
  const totalExpense = opex.reduce((s, a) => s + a.balance, 0);
  const totalTax = tax.reduce((s, a) => s + a.balance, 0);
  return {
    income,
    expense: opex,
    tax,
    totalIncome,
    totalExpense,
    profitBeforeTax: totalIncome - totalExpense,
    totalTax,
    netProfit: totalIncome - totalExpense - totalTax,
  };
}

/** Balance sheet as on `to` (all history up to that date). */
export function balanceSheet(postings: Posting[], f: Filter) {
  const tb = trialBalance(postings, { ...f, from: undefined });
  const assets = tb.filter((a) => a.type === "asset");
  const liabilities = tb.filter((a) => a.type === "liability");
  const equity = tb.filter((a) => a.type === "equity");
  const pl = tb.filter((a) => a.type === "income").reduce((s, a) => s + a.balance, 0) - tb.filter((a) => a.type === "expense").reduce((s, a) => s + a.balance, 0);
  const totalAssets = assets.reduce((s, a) => s + a.balance, 0);
  const totalLiabilities = liabilities.reduce((s, a) => s + a.balance, 0);
  const totalEquity = equity.reduce((s, a) => s + a.balance, 0) + pl;
  return { assets, liabilities, equity, retainedEarnings: pl, totalAssets, totalLiabilities, totalEquity, difference: totalAssets - totalLiabilities - totalEquity };
}

export function ledger(postings: Posting[], account: string, f: Filter) {
  const type = accountType(account);
  const sign = type === "asset" || type === "expense" ? 1 : -1;
  let running = 0;
  let opening = 0;
  const rows: { date: string; memo: string; debit: number; credit: number; balance: number; id: string }[] = [];
  for (const p of postings) {
    if (!inEntity(p, f)) continue;
    for (const l of p.lines) {
      if (l.account !== account) continue;
      const delta = sign * (l.debit_paise - l.credit_paise);
      if (f.from && p.date < f.from) {
        opening += delta;
        continue;
      }
      if (f.to && p.date > f.to) continue;
      running = (rows.length ? running : opening) + delta;
      rows.push({ date: p.date, memo: p.memo, debit: l.debit_paise, credit: l.credit_paise, balance: running, id: p.id });
    }
  }
  return { opening, rows, closing: rows.length ? running : opening };
}

export function gstSummary(postings: Posting[], invoices: Invoice[], f: Filter) {
  const inv = invoices.filter((i) => (!f.entity || f.entity === "all" || i.entity === f.entity) && (!f.from || i.invoice_date >= f.from) && (!f.to || i.invoice_date <= f.to));
  const sum = (rows: Invoice[], k: keyof Invoice) => rows.reduce((s, r) => s + (Number(r[k]) || 0), 0);
  const sales = inv.filter((i) => i.kind === "sale");
  const purchases = inv.filter((i) => i.kind === "purchase" && i.itc_status !== "ineligible");
  const output = { cgst: sum(sales, "cgst_paise"), sgst: sum(sales, "sgst_paise"), igst: sum(sales, "igst_paise") };
  const input = { cgst: sum(purchases, "cgst_paise"), sgst: sum(purchases, "sgst_paise"), igst: sum(purchases, "igst_paise") };
  const outputTotal = output.cgst + output.sgst + output.igst;
  const inputTotal = input.cgst + input.sgst + input.igst;
  const paid = trialBalance(postings, f).find((a) => a.account === ACC.gstPayable);
  const months = new Map<string, { month: string; output: number; input: number; taxableSales: number; taxablePurchases: number }>();
  for (const i of inv) {
    const m = i.invoice_date.slice(0, 7);
    const row = months.get(m) || { month: m, output: 0, input: 0, taxableSales: 0, taxablePurchases: 0 };
    const t = (i.cgst_paise || 0) + (i.sgst_paise || 0) + (i.igst_paise || 0);
    if (i.kind === "sale") {
      row.output += t;
      row.taxableSales += i.taxable_paise || 0;
    } else if (i.itc_status !== "ineligible") {
      row.input += t;
      row.taxablePurchases += i.taxable_paise || 0;
    }
    months.set(m, row);
  }
  return {
    output,
    input,
    outputTotal,
    inputTotal,
    netPayable: outputTotal - inputTotal,
    gstPaid: paid ? paid.debit - paid.credit : 0,
    taxableSales: sum(sales, "taxable_paise"),
    taxablePurchases: sum(purchases, "taxable_paise"),
    pendingReview: inv.filter((i) => i.kind === "purchase" && i.itc_status === "review").length,
    months: [...months.values()].sort((a, b) => a.month.localeCompare(b.month)),
  };
}

/** Outstanding amount per invoice after linked receipts/payments (incl. TDS). */
export function outstanding(invoices: Invoice[], txns: Transaction[]) {
  const settled = new Map<string, number>();
  for (const t of txns) {
    if (!t.invoice_id) continue;
    settled.set(t.invoice_id, (settled.get(t.invoice_id) || 0) + t.amount_paise + (t.tds_paise || 0));
  }
  return invoices.map((i) => {
    const paid = settled.get(i.id) || 0;
    return { invoice: i, settled: paid, due: Math.max(0, i.total_paise - paid) };
  });
}

export function ageing(invoices: Invoice[], txns: Transaction[], asOf: string, kind: "sale" | "purchase") {
  const buckets = [
    { label: "0–30 days", max: 30, amount: 0, count: 0 },
    { label: "31–60 days", max: 60, amount: 0, count: 0 },
    { label: "61–90 days", max: 90, amount: 0, count: 0 },
    { label: "90+ days", max: Infinity, amount: 0, count: 0 },
  ];
  const now = Date.parse(asOf);
  for (const o of outstanding(invoices.filter((i) => i.kind === kind), txns)) {
    if (o.due <= 0) continue;
    const days = Math.max(0, Math.floor((now - Date.parse(o.invoice.invoice_date)) / 86400000));
    const b = buckets.find((x) => days <= x.max)!;
    b.amount += o.due;
    b.count++;
  }
  return buckets;
}

/** Month-wise income and expense from the P&L accounts, plus cash in/out of banks. */
export function monthly(postings: Posting[], f: Filter) {
  const months = new Map<string, { month: string; income: number; expense: number; cashIn: number; cashOut: number }>();
  for (const p of postings) {
    if (!inEntity(p, f) || !inRange(p, f) || p.source === "opening") continue;
    const m = p.date.slice(0, 7);
    const row = months.get(m) || { month: m, income: 0, expense: 0, cashIn: 0, cashOut: 0 };
    for (const l of p.lines) {
      const t = accountType(l.account);
      if (t === "income") row.income += l.credit_paise - l.debit_paise;
      if (t === "expense") row.expense += l.debit_paise - l.credit_paise;
      if (l.account.startsWith("asset:Bank · ")) {
        row.cashIn += l.debit_paise;
        row.cashOut += l.credit_paise;
      }
    }
    months.set(m, row);
  }
  return [...months.values()].sort((a, b) => a.month.localeCompare(b.month));
}

export function categoryTotals(txns: Transaction[]) {
  const map = new Map<string, { category: string; group: string; income: number; expense: number; count: number }>();
  for (const t of txns) {
    if (t.invoice_id) continue;
    const def = categoryDef(t.category);
    const row = map.get(def.name) || { category: def.name, group: def.group, income: 0, expense: 0, count: 0 };
    if (t.direction === "credit") row.income += t.amount_paise;
    else row.expense += t.amount_paise;
    row.count++;
    map.set(def.name, row);
  }
  return [...map.values()];
}

export function topPayees(txns: Transaction[], limit = 8) {
  const map = new Map<string, { name: string; amount: number; count: number }>();
  for (const t of txns) {
    if (t.direction !== "debit") continue;
    const g = categoryDef(t.category).group;
    if (g === "Transfer" || g === "Balance sheet") continue;
    const name = payeeName(t.description);
    const row = map.get(name) || { name, amount: 0, count: 0 };
    row.amount += t.amount_paise;
    row.count++;
    map.set(name, row);
  }
  return [...map.values()].sort((a, b) => b.amount - a.amount).slice(0, limit);
}

export function payeeName(description: string): string {
  const d = description.toUpperCase();
  const upi = d.match(/UPI[\/\-\s]+(?:[A-Z]+[\/\-])?([A-Z][A-Z .&]{2,30}?)(?:[\/\-@]|\s{2}|$)/);
  if (upi) return title(upi[1]);
  const cleaned = d
    .replace(/\b(UPI|NEFT|IMPS|RTGS|POS|ECOM|ACH|NACH|MB|IB|INB|DR|CR|TO|BY|FROM|TRF|TRANSFER)\b/g, " ")
    .replace(/[0-9X*@\/\\:#\-_.]{3,}/g, " ")
    .replace(/[^A-Z &]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return title(cleaned.split(" ").slice(0, 3).join(" ") || description.slice(0, 20));
}
const title = (s: string) => s.trim().toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

/** Statement arithmetic check: opening + movements = closing. */
export function statementCheck(doc: Doc, txns: Transaction[]) {
  if (doc.opening_paise == null || doc.closing_paise == null) return null;
  const rows = txns.filter((t) => t.source_document_id === doc.id);
  const credits = rows.filter((t) => t.direction === "credit").reduce((s, t) => s + t.amount_paise, 0);
  const debits = rows.filter((t) => t.direction === "debit").reduce((s, t) => s + t.amount_paise, 0);
  const expected = doc.kind === "credit_card" ? doc.opening_paise + debits - credits : doc.opening_paise + credits - debits;
  return { credits, debits, expected, closing: doc.closing_paise, difference: expected - doc.closing_paise, ok: expected === doc.closing_paise };
}
