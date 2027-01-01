import test from "node:test";
import assert from "node:assert/strict";
import { parseBankPositioned, parseCardPositioned, leadingDate, money } from "../lib/statement-layouts";
import { identifyDocument } from "../lib/auto-document";
import { sameInvoice } from "../lib/auto-invoice";

const L = (page: number, y: number, ...cells: [number, string][]) => ({ page, y, cells: cells.map(([x, s]) => ({ x, s })) });

test("dates and amounts in statement cells", () => {
  assert.equal(leadingDate("15/11/2026| 09:29")?.date, "2026-11-15");
  assert.equal(leadingDate("23 Nov 26")?.date, "2026-11-23");
  assert.equal(leadingDate("2 Dec 2026")?.date, "2026-12-02");
  assert.equal(leadingDate("19-11-2026 OTHER ATMS")?.rest.trim(), "OTHER ATMS");
  assert.equal(leadingDate("31/02/2026"), null);
  assert.deepEqual(money("1,200.00 Cr"), { paise: 120000, suffix: "CR" });
  assert.deepEqual(money("2000.50"), { paise: 200050, suffix: "" });
  assert.equal(money("000"), null);
});

test("bank: credit column before debit, narration above and below, amounts from the running balance", () => {
  const r = parseBankPositioned([
    L(1, 363, [24, "Date"], [126, "Transaction Reference"], [397, "Credit"], [468, "Debit"], [532, "Balance"]),
    L(1, 351, [12, "Your Opening Balance on 01-11-26:"], [184, "10000.00"]),
    L(1, 336, [19, "02-11-26"], [62, "ACH DEBIT BROKER"], [367, "-"], [436, "0"], [481, "1000.00"], [542, "9000.00"]),
    L(1, 309, [62, "NEFT*FUND HOUSE*COMMISSION"]),
    L(1, 306, [19, "03-11-26"], [367, "-"], [415, "800.00"], [505, "0"], [542, "9800.00"]),
    L(1, 300, [62, "PART 2"]),
  ]);
  assert.deepEqual(r.rows.map((x) => [x.txn_date, x.direction, x.amount_paise]), [["2026-11-02", "debit", 100000], ["2026-11-03", "credit", 80000]]);
  assert.match(r.rows[1].description, /COMMISSION PART 2/);
  assert.equal(r.opening_paise, 1000000);
  assert.equal(r.closing_paise, 980000);
  assert.deepEqual(r.issues, []);
});

test("bank: B/F row is the opening balance, not a transaction", () => {
  const r = parseBankPositioned([
    L(1, 474, [37, "DATE"], [77, "MODE"], [144, "PARTICULARS"], [373, "DEPOSITS"], [432, "WITHDRAWALS"], [527, "BALANCE"]),
    L(1, 459, [35, "01-11-2026"], [144, "B/F"], [523, "1,50,000.00"]),
    L(1, 438, [35, "02-11-2026"], [376, "40,000.00"], [523, "1,90,000.00"]),
    L(1, 156, [35, "19-11-2026 OTHER ATMS"], [459, "4,500.00"], [523, "1,85,500.00"]),
  ]);
  assert.equal(r.opening_paise, 15000000);
  assert.deepEqual(r.rows.map((x) => [x.direction, x.amount_paise]), [["credit", 4000000], ["debit", 450000]]);
});

test("card: amount column by heading, C/D and Cr markers, '+' credits, example rows ignored", () => {
  const r = parseCardPositioned([
    L(1, 696, [30, "Previous Balance"], [357, "Total Outstanding"]),
    L(1, 666, [39, "8,000.00"], [119, "24,000.00"], [205, "2,500.00"], [289, "0.00"], [369, "13,500.00 CR"]),
    L(1, 567, [35, "Date"], [371, "Amount"]),
    L(1, 540, [25, "23 Nov 26"], [71, "PAYMENT RECEIVED"], [373, "8,000.00"], [415, "C"]),
    L(1, 504, [25, "26 Nov 26"], [71, "UPI-FOOD"], [380, "408.44"], [415, "D"]),
    L(1, 492, [25, "27 Nov 26"], [71, "SHOP"], [371, "+ 15"], [380, "100.00"]),
    L(1, 480, [25, "28 Nov 26"], [71, "CC PAYMENT"], [360, "+"], [366, "C"], [372, "50.00"]),
    L(3, 747, [20, "Date"], [300, "Amount"]),
    L(3, 720, [257, "02-Jan-19"], [315, "Example purchase"], [404, "588.82"]),
  ]);
  assert.deepEqual(r.rows.map((x) => [x.direction, x.amount_paise]), [["credit", 800000], ["debit", 40844], ["debit", 10000], ["credit", 5000]]);
  assert.equal(r.opening_paise, 800000);
  assert.equal(r.closing_paise, -1350000);
});

test("bank statement that mentions card numbers is still a bank statement", () => {
  const text = "PLEASE DO NOT SHARE YOUR ATM, DEBIT/CREDIT CARD NUMBER\nSAVING ACCOUNT\nXXXXXXX1234\nIFSC Code SBIN0001234\nYour Opening Balance on 01-11-26: 100.00\nCustomer XXXXXXX5555";
  const id = identifyDocument("statement.pdf", text);
  assert.equal(id.kind, "bank");
  assert.equal(id.account, "SBI •1234");
});

test("the statement's own bank wins over banks named in narration", () => {
  const text = "Visit www.icici.bank.in\nPPF A/c XXXXXXXX7777\nSavings A/c XXXXXXXX4321\nStatement of Transactions in Savings Account\nDATE PARTICULARS DEPOSITS WITHDRAWALS BALANCE\nNEFT-HDFC0000240 BROKERAGE";
  assert.equal(identifyDocument("a.pdf", text).account, "ICICI •4321");
  const card = identifyDocument("b.pdf", "RBL Bank Credit Card\nCard Number XXXXXXXXXXXXXX42 21 Nov 2026 PAYMENT\nTotal Amount Due 5,000.00\nMin. Amt. Due 250.00\nPayment Due Date 09 Jan 2027");
  assert.equal(card.kind, "credit_card");
  assert.equal(card.account, "RBL Card •42");
});

test("duplicate invoice: same number and GSTIN even when the old copy has the wrong party", () => {
  const old = { kind: "sale", invoice_no: "AB/26-27/E/1", party: "27AAAAA0000A1Z5", gstin: "27AAAAA0000A1Z5" };
  assert.ok(sameInvoice(old, { kind: "sale", invoice_no: "ab/26-27/e/1", party: "Some AMC", gstin: "27AAAAA0000A1Z5" }));
  assert.ok(!sameInvoice(old, { kind: "sale", invoice_no: "AB/26-27/E/1", party: "Other AMC", gstin: "27BBBBB1111B1Z6" }));
  assert.ok(!sameInvoice({ ...old, invoice_no: "UNKNOWN" }, { ...old, invoice_no: "UNKNOWN" }));
});
