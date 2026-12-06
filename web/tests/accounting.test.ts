import test from "node:test";
import assert from "node:assert/strict";
import { balanceSheet, buildPostings, gstSummary, isBalanced, profitAndLoss, statementCheck, trialBalance, ageing } from "../lib/accounting";
import { suggestLinks } from "../lib/matching";
import { extractInvoice, parseDate } from "../lib/auto-invoice";
import { identifyDocument } from "../lib/auto-document";
import { fingerprintAll } from "../lib/processing";
import { parsePdfLines, statementBalances } from "../lib/pdf-transactions";
import { paisa, fyOf } from "../lib/types";
import type { Doc, Invoice, Transaction } from "../lib/types";

const tx = (p: Partial<Transaction>): Transaction => ({
  id: p.id || Math.random().toString(36).slice(2),
  fingerprint: "",
  account_label: "HDFC •1234",
  account_kind: "bank",
  entity: "business",
  txn_date: "2026-11-05",
  description: "x",
  amount_paise: 100,
  direction: "debit",
  category: "Uncategorised",
  reference: null,
  source_document_id: "d1",
  reviewed: false,
  ...p,
});
const inv = (p: Partial<Invoice>): Invoice => ({
  id: p.id || "inv1",
  entity: "business",
  kind: "sale",
  invoice_date: "2026-11-01",
  invoice_no: "LK/26/001",
  party: "Acme Mutual Fund",
  gstin: null,
  taxable_paise: 1000000,
  cgst_paise: 90000,
  sgst_paise: 90000,
  igst_paise: 0,
  total_paise: 1180000,
  itc_status: "review",
  notes: null,
  ...p,
});

test("every automatic journal balances and trial balance nets to zero", () => {
  const data = {
    transactions: [
      tx({ id: "a", direction: "credit", amount_paise: 5000000, category: "Sales" }),
      tx({ id: "b", amount_paise: 250000, category: "Rent" }),
      tx({ id: "c", amount_paise: 99900, category: "Uncategorised" }),
      tx({ id: "d", account_kind: "credit_card", account_label: "Axis Card •9999", amount_paise: 45000, category: "Dining" }),
      tx({ id: "e", account_kind: "credit_card", account_label: "Axis Card •9999", direction: "credit", amount_paise: 45000, category: "Card settlement" }),
      tx({ id: "f", amount_paise: 45000, category: "Card settlement" }),
    ],
    invoices: [inv({}), inv({ id: "p1", kind: "purchase", party: "Office Supplier", invoice_no: "B-9", total_paise: 1180050 })],
    documents: [{ id: "d1", account_label: "HDFC •1234", kind: "bank", opening_paise: 10000000, closing_paise: null, month: "2026-11" } as Doc],
    journals: [],
  };
  const postings = buildPostings(data);
  assert.ok(postings.every(isBalanced));
  const tb = trialBalance(postings, {});
  const net = tb.reduce((s, a) => s + a.debit - a.credit, 0);
  assert.equal(net, 0);
  const bs = balanceSheet(postings, {});
  assert.equal(bs.difference, 0);
  // Card purchase paid from bank: transfers in transit nets to zero.
  const transit = tb.find((a) => a.name === "Transfers in transit");
  assert.equal(transit?.balance, 0);
  const pl = profitAndLoss(postings, {});
  assert.equal(pl.totalIncome, 5000000 + 1000000);
});

test("receipt linked to a sale invoice settles the debtor and records TDS, no double income", () => {
  const invoice = inv({});
  const receipt = tx({ id: "r", direction: "credit", amount_paise: 1180000 - 50000, description: "NEFT CR ACME MUTUAL FUND", category: "Commission income" });
  const links = suggestLinks([invoice], [receipt]);
  assert.equal(links.length, 1);
  assert.equal(links[0].tds_paise, 50000);
  receipt.invoice_id = links[0].invoice_id;
  receipt.tds_paise = links[0].tds_paise;
  const postings = buildPostings({ transactions: [receipt], invoices: [invoice], documents: [], journals: [] });
  const tb = trialBalance(postings, {});
  assert.equal(tb.find((a) => a.name.startsWith("Trade receivables"))?.balance ?? 0, 0);
  assert.equal(tb.find((a) => a.name === "TDS receivable")?.balance, 50000);
  assert.equal(profitAndLoss(postings, {}).totalIncome, 1000000);
  assert.equal(ageing([invoice], [receipt], "2026-12-31", "sale").reduce((s, b) => s + b.amount, 0), 0);
});

test("brokerage and GST received separately both link to one commission invoice", () => {
  const invoice = inv({ commission: true });
  const brokerage = tx({ id: "b1", direction: "credit", amount_paise: 1000000 - 50000, description: "ACME MUTUAL FUND BROKERAGE", txn_date: "2026-10-20" });
  const gst = tx({ id: "g1", direction: "credit", amount_paise: 180000, description: "ACME MF GST REIMB", txn_date: "2026-11-25" });
  const links = suggestLinks([invoice], [brokerage, gst]);
  assert.equal(links.length, 2);
});

test("GST summary: output minus eligible input", () => {
  const sale = inv({});
  const buy = inv({ id: "p", kind: "purchase", cgst_paise: 9000, sgst_paise: 9000, taxable_paise: 100000, total_paise: 118000, itc_status: "eligible" });
  const blocked = inv({ id: "q", kind: "purchase", cgst_paise: 900, sgst_paise: 900, taxable_paise: 10000, total_paise: 11800, itc_status: "ineligible" });
  const postings = buildPostings({ transactions: [], invoices: [sale, buy, blocked], documents: [], journals: [] });
  const g = gstSummary(postings, [sale, buy, blocked], {});
  assert.equal(g.outputTotal, 180000);
  assert.equal(g.inputTotal, 18000);
  assert.equal(g.netPayable, 162000);
  assert.ok(postings.every(isBalanced));
});

test("identical same-day transactions are kept; re-upload yields identical fingerprints", async () => {
  const rows = [
    { txn_date: "2026-06-05", description: "UPI SWIGGY", amount_paise: 25000, direction: "debit" as const, reference: null },
    { txn_date: "2026-06-05", description: "UPI SWIGGY", amount_paise: 25000, direction: "debit" as const, reference: null },
  ];
  const a = await fingerprintAll(rows, "HDFC");
  const b = await fingerprintAll(rows, "HDFC");
  assert.notEqual(a[0], a[1]);
  assert.deepEqual(a, b);
});

test("invoice extraction: typical GST tax invoice", () => {
  const text = [
    "SHREE TRADERS",
    "GSTIN: 24AAAAA0000A1Z5",
    "TAX INVOICE",
    "Invoice No: ST/2026/145   Invoice Date: 12-Nov-2026",
    "Bill To: Gohil Test Business",
    "GSTIN: 24BBBBB1111B1Z6",
    "1 Printer paper 998314 10 500.00 5,000.00",
    "Taxable Value 5,000.00",
    "CGST @ 9% 450.00",
    "SGST @ 9% 450.00",
    "Grand Total ₹ 5,900.00",
  ].join("\n");
  const r = extractInvoice(text, { gstin: "24BBBBB1111B1Z6", business_name: "Gohil Test Business" })!;
  assert.equal(r.kind, "purchase");
  assert.equal(r.invoice_no, "ST/2026/145");
  assert.equal(r.invoice_date, "2026-11-12");
  assert.equal(r.taxable_paise, 500000);
  assert.equal(r.cgst_paise, 45000);
  assert.equal(r.total_paise, 590000);
  assert.equal(r.gstin, "24AAAAA0000A1Z5");
  assert.deepEqual(r.issues, []);
  // Same document seen from the seller's side is a sale to the buyer.
  const sale = extractInvoice(text, { gstin: "24AAAAA0000A1Z5" })!;
  assert.equal(sale.kind, "sale");
  assert.equal(sale.party, "Gohil Test Business");
  assert.equal(sale.gstin, "24BBBBB1111B1Z6");
});

test("dates and money parsing", () => {
  assert.equal(parseDate("05/06/2026"), "2026-06-05");
  assert.equal(parseDate("5 Jun 2026"), "2026-06-05");
  assert.equal(parseDate("31/02/2026"), null);
  assert.equal(paisa("1,23,456.78"), 12345678);
  assert.equal(paisa("(1,200.00)"), -120000);
  assert.ok(Number.isNaN(paisa("abc")));
  assert.equal(fyOf("2026-03-31"), "2025-26");
  assert.equal(fyOf("2026-04-01"), "2026-27");
});

test("document identification", () => {
  assert.equal(identifyDocument("hdfc.pdf", "HDFC BANK Statement of Account Account No : 50100012341234 Opening Balance").kind, "bank");
  const card = identifyDocument("card.pdf", "Axis Bank Credit Card Statement Card No: 4111 XXXX XXXX 9876 Total Amount Due Minimum Amount Due");
  assert.equal(card.kind, "credit_card");
  assert.equal(card.account, "Axis Card •9876");
  assert.equal(identifyDocument("inv.pdf", "TAX INVOICE Invoice No: 1 GSTIN").kind, "invoice");
});

test("credit-card statement credits (payments/refunds) are credits", () => {
  const lines = [
    "Credit Card Statement",
    "Previous Balance 12,000.00",
    "Date Transaction details Amount",
    "02/11/2026 AMAZON PAY INDIA 1,499.00",
    "05/11/2026 PAYMENT RECEIVED THANK YOU 12,000.00 Cr",
    "Total Amount Due 1,499.00",
  ];
  const r = parsePdfLines(lines, "credit_card");
  assert.equal(r.rows.length, 2);
  assert.equal(r.rows[0].direction, "debit");
  assert.equal(r.rows[1].direction, "credit");
  assert.equal(r.opening_paise, 1200000);
  assert.equal(r.closing_paise, 149900);
  const doc = { id: "d", kind: "credit_card", opening_paise: 1200000, closing_paise: 149900 } as Doc;
  const txns = r.rows.map((x, i) => tx({ id: String(i), source_document_id: "d", amount_paise: x.amount_paise, direction: x.direction }));
  assert.equal(statementCheck(doc, txns)?.ok, true);
});

test("bank statement balances from summary lines", () => {
  const b = statementBalances(["Opening Balance 1,000.00", "Closing Balance 2,500.50"], "bank");
  assert.deepEqual(b, { opening: 100000, closing: 250050 });
});
