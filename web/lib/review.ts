// Setting categories by hand: applies the choice, teaches Lekha, and offers the
// same choice for similar uncategorised entries.
import * as api from "./api";
import type { LedgerData } from "./api";
import { learnKey } from "./categories";
import { payeeName } from "./accounting";
import type { Transaction } from "./types";

export const needsCategory = (t: Transaction) => t.category === "Uncategorised" && !t.invoice_id;

/** Key that groups "the same payee": learned key, else the cleaned payee name. */
export const similarKey = (t: Transaction) => (learnKey(t.description) || payeeName(t.description).toUpperCase()) + "|" + t.direction;

export type ReviewGroup = { key: string; label: string; direction: "credit" | "debit"; items: Transaction[]; total: number };

export function reviewGroups(txns: Transaction[]): ReviewGroup[] {
  const map = new Map<string, ReviewGroup>();
  for (const t of txns.filter(needsCategory)) {
    const key = similarKey(t);
    const g = map.get(key) || { key, label: payeeName(t.description), direction: t.direction, items: [], total: 0 };
    g.items.push(t);
    g.total += t.amount_paise;
    map.set(key, g);
  }
  return [...map.values()].sort((a, b) => b.items.length - a.items.length || b.total - a.total);
}

/**
 * Set `category` on the given transactions. With `similar`, every other
 * uncategorised entry from the same payee (same direction) gets it too, and the
 * rule is remembered for future uploads.
 */
export async function applyCategory(data: LedgerData, ids: string[], category: string, similar = true) {
  const closed = new Set(data.settings.closed_months || []);
  const chosen = data.transactions.filter((t) => ids.includes(t.id) && !closed.has(t.txn_date.slice(0, 7)));
  if (!chosen.length) throw new Error("These entries are in a closed month.");
  const all = new Set(chosen.map((t) => t.id));
  if (similar) {
    const keys = new Set(chosen.map(similarKey));
    for (const t of data.transactions) if (needsCategory(t) && keys.has(similarKey(t)) && !closed.has(t.txn_date.slice(0, 7))) all.add(t.id);
  }
  await api.update("transactions", [...all], { category, reviewed: true });
  if (similar) {
    const learned = { ...(data.settings.learned || {}) };
    for (const t of chosen) {
      const k = learnKey(t.description);
      if (k) learned[k] = category;
    }
    // Send only the changed field: the server merges, so other settings are never overwritten.
    await api.upsert("settings", [{ id: data.settings.id, learned }]);
  }
  return all.size;
}
