"use client";
import { useMemo, useState } from "react";
import type { LedgerData } from "@/lib/api";
import * as api from "@/lib/api";
import { allCategories, isTransfer } from "@/lib/categories";
import { applyCategory } from "@/lib/review";
import { CategoryPicker } from "./ReviewQueue";
import { candidateInvoices } from "@/lib/matching";
import { money, type Entity, type Transaction } from "@/lib/types";

const PAGE = 100;

export default function TransactionsTab({ data, txns, reload }: { data: LedgerData; txns: Transaction[]; reload: () => Promise<LedgerData | null> }) {
  const [q, setQ] = useState("");
  const [cat, setCat] = useState("all");
  const [acct, setAcct] = useState("all");
  const [view, setView] = useState<"all" | "review" | "in" | "out">("all");
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState(false);
  const [linking, setLinking] = useState<string | null>(null);
  const closed = new Set(data.settings.closed_months || []);
  const accounts = useMemo(() => [...new Set(txns.map((t) => t.account_label))].sort(), [txns]);
  const invoiceNo = useMemo(() => new Map(data.invoices.map((i) => [i.id, i])), [data.invoices]);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return txns.filter(
      (t) =>
        (cat === "all" || t.category === cat) &&
        (acct === "all" || t.account_label === acct) &&
        (view === "all" || (view === "review" ? (t.category === "Uncategorised" && !t.invoice_id) || !t.reviewed : view === "in" ? t.direction === "credit" : t.direction === "debit")) &&
        (!needle || t.description.toLowerCase().includes(needle) || String(t.amount_paise / 100).includes(needle) || (t.reference || "").toLowerCase().includes(needle)),
    );
  }, [txns, q, cat, acct, view]);
  const shown = rows.slice(page * PAGE, (page + 1) * PAGE);
  const totals = rows.reduce((s, t) => (t.direction === "credit" ? { ...s, in: s.in + t.amount_paise } : { ...s, out: s.out + t.amount_paise }), { in: 0, out: 0 });

  async function setCategory(t: Transaction, category: string) {
    if (closed.has(t.txn_date.slice(0, 7))) return alert("This month is closed.");
    setBusy(true);
    try {
      // Also sets other uncategorised entries from the same payee and remembers the rule.
      await applyCategory(data, [t.id], category, t.category === "Uncategorised");
      await reload();
    } catch (e) {
      alert((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function patch(ids: string[], p: Partial<Transaction>) {
    setBusy(true);
    try {
      await api.update("transactions", ids, p);
      await reload();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card">
      <div className="toolbar">
        <input placeholder="Search description, amount, reference…" value={q} onChange={(e) => (setQ(e.target.value), setPage(0))} />
        <select value={view} onChange={(e) => (setView(e.target.value as typeof view), setPage(0))}>
          <option value="all">All</option>
          <option value="review">Needs review</option>
          <option value="in">Money in</option>
          <option value="out">Money out</option>
        </select>
        <select value={cat} onChange={(e) => (setCat(e.target.value), setPage(0))}>
          <option value="all">All categories</option>
          {allCategories().map((c) => (
            <option key={c.name}>{c.name}</option>
          ))}
        </select>
        <select value={acct} onChange={(e) => (setAcct(e.target.value), setPage(0))}>
          <option value="all">All accounts</option>
          {accounts.map((a) => (
            <option key={a}>{a}</option>
          ))}
        </select>
        {view === "review" && shown.length > 0 && (
          <button className="btn ghost" disabled={busy} onClick={() => void patch(shown.filter((t) => t.category !== "Uncategorised").map((t) => t.id), { reviewed: true })}>
            Mark categorised as reviewed
          </button>
        )}
      </div>
      <p className="small muted">
        {rows.length} entries · in {money(totals.in)} · out {money(totals.out)}. Changing a category teaches Lekha — similar entries and future uploads follow.
      </p>
      <div className="table-wrap">
        <table className="txns">
          <thead>
            <tr>
              <th>Date</th>
              <th>Description</th>
              <th>Account</th>
              <th className="num">Amount</th>
              <th>Category</th>
              <th>Book</th>
              <th>Invoice</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((t) => {
              const inv = t.invoice_id ? invoiceNo.get(t.invoice_id) : undefined;
              const locked = closed.has(t.txn_date.slice(0, 7));
              return (
                <tr key={t.id} className={t.category === "Uncategorised" && !t.invoice_id ? "flag" : ""}>
                  <td className="nowrap">{t.txn_date}</td>
                  <td className="desc" title={t.description}>
                    {t.description}
                    {t.reference ? <small className="muted"> · {t.reference}</small> : null}
                  </td>
                  <td className="small">{t.account_label}</td>
                  <td className={"num " + (t.direction === "credit" ? "in" : "out")}>{(t.direction === "credit" ? "+" : "−") + money(t.amount_paise)}</td>
                  <td>
                    <CategoryPicker value={t.category} direction={t.direction} data={data} reload={reload} disabled={busy || locked} onChange={(c) => void setCategory(t, c)} />
                  </td>
                  <td>
                    <select value={t.entity} disabled={busy || locked} onChange={(e) => void patch([t.id], { entity: e.target.value as Entity })}>
                      <option value="business">Business</option>
                      <option value="personal">Personal</option>
                      <option value="unassigned">Unassigned</option>
                    </select>
                  </td>
                  <td className="small">
                    {inv ? (
                      <>
                        {inv.invoice_no}
                        {t.tds_paise ? <span className="muted"> (TDS {money(t.tds_paise)})</span> : null}{" "}
                        <button className="link" disabled={busy || locked} onClick={() => void patch([t.id], { invoice_id: null, tds_paise: 0 })}>
                          unlink
                        </button>
                      </>
                    ) : isTransfer(t.category) ? (
                      <span className="muted">—</span>
                    ) : linking === t.id ? (
                      <LinkPicker
                        t={t}
                        data={data}
                        onPick={async (invoiceId, tds) => {
                          setLinking(null);
                          if (invoiceId) await patch([t.id], { invoice_id: invoiceId, tds_paise: tds });
                        }}
                      />
                    ) : (
                      <button className="link" disabled={busy || locked} onClick={() => setLinking(t.id)}>
                        link…
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {rows.length > PAGE && (
        <div className="pager">
          <button className="btn ghost" disabled={!page} onClick={() => setPage(page - 1)}>
            ← Prev
          </button>
          <span>
            Page {page + 1} of {Math.ceil(rows.length / PAGE)}
          </span>
          <button className="btn ghost" disabled={(page + 1) * PAGE >= rows.length} onClick={() => setPage(page + 1)}>
            Next →
          </button>
        </div>
      )}
    </div>
  );
}

function LinkPicker({ t, data, onPick }: { t: Transaction; data: LedgerData; onPick: (invoiceId: string | null, tds: number) => void }) {
  const options = candidateInvoices(t, data.invoices, data.transactions).slice(0, 15);
  const [id, setId] = useState(options[0]?.invoice.id || "");
  const [tds, setTds] = useState("0");
  if (!options.length)
    return (
      <span className="muted">
        No open {t.direction === "credit" ? "sales invoices" : "purchase bills"}.{" "}
        <button className="link" onClick={() => onPick(null, 0)}>
          close
        </button>
      </span>
    );
  return (
    <span className="linker">
      <select value={id} onChange={(e) => setId(e.target.value)}>
        {options.map((o) => (
          <option key={o.invoice.id} value={o.invoice.id}>
            {o.invoice.invoice_no} · {o.invoice.party.slice(0, 20)} · due {money(o.due)}
          </option>
        ))}
      </select>
      {t.direction === "credit" && <input className="tiny" value={tds} onChange={(e) => setTds(e.target.value)} title="TDS deducted by payer (₹)" placeholder="TDS ₹" />}
      <button className="link" onClick={() => onPick(id, Math.max(0, Math.round(Number(tds || 0) * 100)) || 0)}>
        save
      </button>
      <button className="link" onClick={() => onPick(null, 0)}>
        cancel
      </button>
    </span>
  );
}
