import test from "node:test";
import assert from "node:assert/strict";
import { reviewGroups, needsCategory } from "../lib/review";
import { setCustomCategories, categoryAccount, allCategories } from "../lib/categories";
import { buildPostings, profitAndLoss, isBalanced } from "../lib/accounting";
import type { Transaction } from "../lib/types";

const tx = (id: string, description: string, amount: number, direction: "credit" | "debit" = "debit", extra: Partial<Transaction> = {}): Transaction => ({
  id, fingerprint: id, account_label: "HDFC •1", account_kind: "bank", entity: "business", txn_date: "2026-11-0" + (Number(id) % 9 + 1),
  description, amount_paise: amount, direction, category: "Uncategorised", reference: null, source_document_id: null, reviewed: false, ...extra,
});

test("uncategorised entries are grouped by payee and direction; linked ones are excluded", () => {
  const g = reviewGroups([
    tx("1", "UPI/RAMESH KIRANA/123", 5000),
    tx("2", "UPI/RAMESH KIRANA/456", 7000),
    tx("3", "NEFT CR RAMESH KIRANA", 9000, "credit"),
    tx("4", "MYSTERY XYZ", 100, "debit", { invoice_id: "inv" }),
    tx("5", "ZOMATO", 100, "debit", { category: "Dining" }),
  ]);
  assert.equal(g.length, 2);
  assert.equal(g[0].items.length, 2);
  assert.equal(g[0].total, 12000);
  assert.ok(!needsCategory(tx("4", "x", 1, "debit", { invoice_id: "i" })));
});

test("custom categories post to their own income/expense account", () => {
  setCustomCategories([{ name: "Staff welfare", group: "Expense" }, { name: "Rent received", group: "Income" }]);
  assert.equal(categoryAccount("Staff welfare"), "expense:Staff welfare");
  assert.ok(allCategories().some((c) => c.name === "Rent received" && c.custom));
  const postings = buildPostings({ transactions: [tx("1", "TEA", 25000, "debit", { category: "Staff welfare" }), tx("2", "TENANT", 100000, "credit", { category: "Rent received" })], invoices: [], documents: [], journals: [] });
  assert.ok(postings.every(isBalanced));
  const pl = profitAndLoss(postings, {});
  assert.equal(pl.expense.find((a) => a.name === "Staff welfare")?.balance, 25000);
  assert.equal(pl.income.find((a) => a.name === "Rent received")?.balance, 100000);
  setCustomCategories([]);
  assert.equal(categoryAccount("Staff welfare"), "asset:Suspense (to review)");
});
