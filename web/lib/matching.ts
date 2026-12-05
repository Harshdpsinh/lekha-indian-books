// Links bank receipts/payments to invoices so the receivable/payable is settled
// and income is not counted twice. Only unambiguous matches are applied automatically.
import { outstanding } from "./accounting";
import { isTransfer } from "./categories";
import type { Invoice, Transaction } from "./types";

export type Link = { transaction_id: string; invoice_id: string; tds_paise: number; reason: string };

const DAY = 86400000;
const words = (s: string) =>
  s
    .toUpperCase()
    .replace(/[^A-Z0-9 ]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !["PRIVATE", "LIMITED", "INDIA", "COMPANY", "SERVICES", "MUTUAL", "FUND", "MANAGEMENT", "ASSET"].includes(w));

function partyMatches(inv: Invoice, t: Transaction) {
  const desc = (t.description + " " + (t.reference || "")).toUpperCase();
  if (inv.invoice_no && inv.invoice_no.length >= 4 && desc.includes(inv.invoice_no.toUpperCase())) return true;
  return words(inv.party).some((w) => desc.includes(w));
}

/** Amounts a payer could send for this invoice, with the TDS that explains the gap. */
function expectedAmounts(inv: Invoice, due: number): { amount: number; tds: number; what: string }[] {
  const gst = (inv.cgst_paise || 0) + (inv.sgst_paise || 0) + (inv.igst_paise || 0);
  const out = [{ amount: due, tds: 0, what: "full amount" }];
  if (inv.kind === "sale") {
    for (const rate of [1, 2, 5, 10]) {
      const tds = Math.round((inv.taxable_paise * rate) / 100);
      out.push({ amount: due - tds, tds, what: `after ${rate}% TDS` });
    }
    // Commission flows: brokerage and GST often arrive separately.
    if (gst && due >= gst) out.push({ amount: gst, tds: 0, what: "GST portion" });
    if (inv.taxable_paise && due >= inv.taxable_paise) {
      out.push({ amount: inv.taxable_paise, tds: 0, what: "taxable portion" });
      for (const rate of [2, 5, 10]) {
        const tds = Math.round((inv.taxable_paise * rate) / 100);
        out.push({ amount: inv.taxable_paise - tds, tds, what: `taxable portion after ${rate}% TDS` });
      }
    }
  }
  return out.filter((x) => x.amount > 0);
}

export function suggestLinks(invoices: Invoice[], txns: Transaction[]): Link[] {
  const links: Link[] = [];
  const used = new Set(txns.filter((t) => t.invoice_id).map((t) => t.id));
  const open = outstanding(invoices, txns).filter((o) => o.due > 0);
  for (const { invoice: inv, due } of open) {
    const wantDir = inv.kind === "sale" ? "credit" : "debit";
    const invDate = Date.parse(inv.invoice_date);
    let remaining = due;
    const pool = txns.filter((t) => {
      if (used.has(t.id) || t.direction !== wantDir || isTransfer(t.category)) return false;
      if (inv.entity !== "unassigned" && t.entity !== "unassigned" && t.entity !== inv.entity) return false;
      const d = Date.parse(t.txn_date);
      return d >= invDate - 60 * DAY && d <= invDate + 180 * DAY;
    });
    for (const exp of expectedAmounts(inv, remaining)) {
      if (remaining <= 0) break;
      const hits = pool.filter((t) => !used.has(t.id) && t.amount_paise === exp.amount);
      const named = hits.filter((t) => partyMatches(inv, t));
      // Apply only when the match is unique; a name match is required unless it is the exact full amount.
      const pick = named.length === 1 ? named[0] : hits.length === 1 && exp.what === "full amount" && exp.amount >= 100000 ? hits[0] : null;
      if (!pick) continue;
      used.add(pick.id);
      remaining -= exp.amount + exp.tds;
      links.push({ transaction_id: pick.id, invoice_id: inv.id, tds_paise: exp.tds, reason: `${exp.what}${named.length ? ", name matched" : ""}` });
    }
  }
  return links;
}

/** Manual-link helper: open invoices that could match a transaction, best first. */
export function candidateInvoices(t: Transaction, invoices: Invoice[], txns: Transaction[]) {
  const wantKind = t.direction === "credit" ? "sale" : "purchase";
  return outstanding(invoices, txns)
    .filter((o) => o.invoice.kind === wantKind && o.due > 0)
    .map((o) => ({ ...o, score: (partyMatches(o.invoice, t) ? 2 : 0) + (expectedAmounts(o.invoice, o.due).some((e) => e.amount === t.amount_paise) ? 3 : 0) }))
    .sort((a, b) => b.score - a.score || b.invoice.invoice_date.localeCompare(a.invoice.invoice_date));
}
