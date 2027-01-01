"use client";
import { useMemo, useState } from "react";
import type { LedgerData } from "@/lib/api";
import { ageing, balanceSheet, buildPostings, categoryTotals, gstSummary, monthly, profitAndLoss, topPayees, trialBalance, type Filter } from "@/lib/accounting";
import { caPackExcel, monthZip, summaryPdf, transactionsCsv } from "@/lib/exports";
import { fyOf, fyRange, money0, monthLabel, type Entity } from "@/lib/types";
import { MonthBars, RankBars } from "./Charts";
import TransactionsTab from "./TransactionsTab";
import ReviewQueue from "./ReviewQueue";
import InvoicesTab from "./InvoicesTab";
import AccountingTab from "./AccountingTab";

type Tab = "Overview" | "Transactions" | "Invoices & GST" | "Accounts";
const TABS: Tab[] = ["Overview", "Transactions", "Invoices & GST", "Accounts"];

export default function Dashboard({ data, reload }: { data: LedgerData; reload: () => Promise<LedgerData | null> }) {
  const today = new Date().toISOString().slice(0, 10);
  const fys = useMemo(() => {
    const s = new Set<string>([fyOf(today)]);
    data.transactions.forEach((t) => s.add(fyOf(t.txn_date)));
    data.invoices.forEach((i) => s.add(fyOf(i.invoice_date)));
    return [...s].sort().reverse();
  }, [data, today]);
  const latestWithData = useMemo(() => {
    const d = [...data.transactions.map((t) => t.txn_date), ...data.invoices.map((i) => i.invoice_date)].sort().pop();
    return d ? fyOf(d) : fyOf(today);
  }, [data, today]);
  const [fy, setFy] = useState(latestWithData);
  const [month, setMonth] = useState("all");
  const [entity, setEntity] = useState<Entity | "all">("all");
  const [tab, setTab] = useState<Tab>("Overview");
  const [busy, setBusy] = useState("");

  const range = fyRange(fy);
  const f: Filter = month === "all" ? { ...range, entity } : { from: month + "-01", to: lastDay(month), entity };
  const months = Array.from({ length: 12 }, (_, i) => {
    const y = Number(fy.slice(0, 4)) + (i >= 9 ? 1 : 0);
    return `${y}-${String(((i + 3) % 12) + 1).padStart(2, "0")}`;
  });
  const label = month === "all" ? `FY ${fy}` : monthLabel(month);

  const postings = useMemo(() => buildPostings(data), [data]);
  const txns = useMemo(
    () => data.transactions.filter((t) => t.txn_date >= f.from! && t.txn_date <= f.to! && (entity === "all" || t.entity === entity)).sort((a, b) => b.txn_date.localeCompare(a.txn_date)),
    [data.transactions, f.from, f.to, entity],
  );
  const pl = useMemo(() => profitAndLoss(postings, f), [postings, f.from, f.to, entity]); // eslint-disable-line
  const bs = useMemo(() => balanceSheet(postings, f), [postings, f.to, entity]); // eslint-disable-line
  const gst = useMemo(() => gstSummary(postings, data.invoices, f), [postings, data.invoices, f.from, f.to, entity]); // eslint-disable-line
  const series = useMemo(() => {
    const m = monthly(postings, { ...range, entity });
    return months.map((k) => m.find((x) => x.month === k) || { month: k, income: 0, expense: 0, cashIn: 0, cashOut: 0 }).filter((x, i, arr) => x.income || x.expense || arr.slice(i).some((y) => y.income || y.expense));
  }, [postings, fy, entity]); // eslint-disable-line
  const cats = useMemo(() => categoryTotals(txns), [txns]);
  const payees = useMemo(() => topPayees(txns), [txns]);
  const tb = useMemo(() => trialBalance(postings, { to: f.to! > today ? today : f.to, entity }), [postings, f.to, entity, today]);
  const banks = tb.filter((a) => a.account.startsWith("asset:Bank · ") || a.account.startsWith("liability:Credit card · "));
  const recv = ageing(data.invoices.filter((i) => entity === "all" || i.entity === entity), data.transactions, f.to!, "sale");
  const pay = ageing(data.invoices.filter((i) => entity === "all" || i.entity === entity), data.transactions, f.to!, "purchase");
  const toReview = txns.filter((t) => t.category === "Uncategorised" && !t.invoice_id).length;
  const asOf = f.to! > today ? today : f.to!;
  const suspense = tb.find((a) => a.name === "Suspense (to review)");
  const empty = !data.transactions.length && !data.invoices.length;

  async function exp(kind: "xlsx" | "pdf" | "csv" | "zip") {
    setBusy(kind);
    try {
      if (kind === "xlsx") await caPackExcel(label, data, postings, f, txns);
      if (kind === "pdf") await summaryPdf(label, data, postings, f);
      if (kind === "csv") transactionsCsv(label, txns);
      if (kind === "zip") await monthZip(month, data);
    } catch (e) {
      alert("Export failed: " + (e as Error).message);
    }
    setBusy("");
  }

  return (
    <section className="stack">
      <div className="card filters">
        <label>
          Financial year
          <select
            value={fy}
            onChange={(e) => {
              setFy(e.target.value);
              setMonth("all");
            }}
          >
            {fys.map((y) => (
              <option key={y} value={y}>
                FY {y}
              </option>
            ))}
          </select>
        </label>
        <label>
          Month
          <select value={month} onChange={(e) => setMonth(e.target.value)}>
            <option value="all">Whole year (Apr–Mar)</option>
            {months.map((m) => (
              <option key={m} value={m}>
                {monthLabel(m)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Book
          <select value={entity} onChange={(e) => setEntity(e.target.value as Entity | "all")}>
            <option value="all">All books</option>
            <option value="business">Business</option>
            <option value="personal">Personal</option>
            <option value="unassigned">Unassigned</option>
          </select>
        </label>
        <div className="exports">
          <button className="btn" disabled={!!busy || empty} onClick={() => void exp("xlsx")}>
            {busy === "xlsx" ? "Preparing…" : "CA pack (Excel)"}
          </button>
          <button className="btn ghost" disabled={!!busy || empty} onClick={() => void exp("pdf")}>
            Summary PDF
          </button>
          <button className="btn ghost" disabled={!!busy || !txns.length} onClick={() => void exp("csv")}>
            CSV
          </button>
          {month !== "all" && (
            <button className="btn ghost" disabled={!!busy} onClick={() => void exp("zip")}>
              Month ZIP
            </button>
          )}
        </div>
      </div>

      {empty && <p className="notice">No data yet. Go to <b>Upload</b>, pick a month and drop your statements and invoices.</p>}
      {!empty && !txns.length && <p className="notice">No bank or card transactions in this period, so the CSV export is off. The CA pack still includes the invoices.</p>}

      <div className="kpis">
        <Kpi label="Income" value={pl.totalIncome} tone="in" />
        <Kpi label="Expenses" value={pl.totalExpense + pl.totalTax} tone="out" />
        <Kpi label="Net profit" value={pl.netProfit} tone={pl.netProfit >= 0 ? "in" : "out"} />
        <Kpi label="GST payable (draft)" value={gst.netPayable} sub={`Output ${money0(gst.outputTotal)} − ITC ${money0(gst.inputTotal)}`} />
        <Kpi label="To receive" value={recv.reduce((s, b) => s + b.amount, 0)} sub={`${recv.reduce((s, b) => s + b.count, 0)} invoices`} />
        <Kpi label="To pay" value={pay.reduce((s, b) => s + b.amount, 0)} sub={`${pay.reduce((s, b) => s + b.count, 0)} bills`} />
        <Kpi label="Cash & bank" value={banks.filter((b) => b.type === "asset").reduce((s, a) => s + a.balance, 0)} sub={`as on ${asOf}`} />
        <Kpi
          label="To review"
          count={toReview}
          sub={suspense && suspense.balance ? `${money0(Math.abs(suspense.balance))} in suspense` : "uncategorised entries"}
          onClick={() => {
            setTab("Overview");
            setTimeout(() => document.querySelector(".review")?.scrollIntoView({ behavior: "smooth" }), 50);
          }}
        />
      </div>

      <nav className="tabs">
        {TABS.map((t) => (
          <button key={t} className={t === tab ? "active" : ""} onClick={() => setTab(t)}>
            {t}
            {t === "Transactions" && toReview ? <span className="badge">{toReview}</span> : null}
          </button>
        ))}
      </nav>

      {tab === "Overview" && <ReviewQueue data={data} reload={reload} />}
      {tab === "Overview" && (
        <div className="grid2">
          <div className="card span2">
            <h3>Income vs expenses — FY {fy}</h3>
            <div className="legend">
              <span className="dot in" /> Income <span className="dot out" /> Expenses
            </div>
            <MonthBars data={series} />
          </div>
          <div className="card">
            <h3>Where the money went — {label}</h3>
            <RankBars
              rows={[...pl.expense, ...pl.tax]
                .filter((a) => a.balance > 0)
                .sort((a, b) => b.balance - a.balance)
                .slice(0, 10)
                .map((a) => ({ label: a.name, value: a.balance, note: cats.find((c) => c.category === a.name) ? `${cats.find((c) => c.category === a.name)!.count}×` : undefined }))}
            />
          </div>
          <div className="card">
            <h3>Income by head — {label}</h3>
            <RankBars
              tone="in"
              rows={pl.income
                .filter((a) => a.balance > 0)
                .sort((a, b) => b.balance - a.balance)
                .map((a) => ({ label: a.name, value: a.balance }))}
            />
          </div>
          <div className="card">
            <h3>Top payees</h3>
            <RankBars rows={payees.map((p) => ({ label: p.name, value: p.amount, note: `${p.count}×` }))} />
          </div>
          <div className="card">
            <h3>Bank & card balances (as on {asOf})</h3>
            <table>
              <tbody>
                {banks.length === 0 && (
                  <tr>
                    <td className="muted">No accounts yet.</td>
                  </tr>
                )}
                {banks.map((b) => (
                  <tr key={b.account}>
                    <td>{b.name}</td>
                    <td className="num">{b.type === "liability" ? (b.balance >= 0 ? `${money0(b.balance)} owed` : `${money0(-b.balance)} credit`) : money0(b.balance)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="small muted">Starts from the opening balance printed on your earliest statement.</p>
          </div>
          <div className="card">
            <h3>Receivables ageing</h3>
            <Ageing rows={recv} />
          </div>
          <div className="card">
            <h3>Payables ageing</h3>
            <Ageing rows={pay} />
          </div>
          <div className="card">
            <h3>Health checks</h3>
            <ul className="checks">
              <Check ok={bs.difference === 0} text={bs.difference === 0 ? "Books balance (assets = liabilities + capital)" : `Balance sheet differs by ${money0(bs.difference)}`} />
              <Check ok={!toReview} text={toReview ? `${toReview} transactions need a category` : "All transactions categorised"} />
              <Check ok={!gst.pendingReview} text={gst.pendingReview ? `${gst.pendingReview} purchase bills need an ITC decision` : "ITC reviewed for all purchase bills"} />
              <Check
                ok={!tb.find((a) => a.name === "Transfers in transit" && a.balance !== 0)}
                text={(() => {
                  const t = tb.find((a) => a.name === "Transfers in transit");
                  return t && t.balance ? `${money0(Math.abs(t.balance))} of transfers/card payments without the other side — upload the matching statement` : "Transfers between your accounts match";
                })()}
              />
              <Check
                ok={data.documents.every((d) => d.status !== "needs-review")}
                text={data.documents.some((d) => d.status === "needs-review") ? `${data.documents.filter((d) => d.status === "needs-review").length} documents need review (see Upload)` : "All documents read cleanly"}
              />
            </ul>
          </div>
        </div>
      )}
      {tab === "Transactions" && <TransactionsTab data={data} txns={txns} reload={reload} />}
      {tab === "Invoices & GST" && <InvoicesTab data={data} gst={gst} f={f} reload={reload} />}
      {tab === "Accounts" && <AccountingTab data={data} postings={postings} f={f} label={label} reload={reload} />}
      <p className="small muted center">Prepared automatically from your documents. Review before filing returns; GST figures are a draft until matched with GSTR-2B.</p>
    </section>
  );
}

function lastDay(month: string) {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}
function Kpi({ label, value, count, sub, tone, onClick }: { label: string; value?: number; count?: number; sub?: string; tone?: "in" | "out"; onClick?: () => void }) {
  return (
    <div className={"kpi" + (onClick ? " clickable" : "")} onClick={onClick}>
      <span>{label}</span>
      <strong className={tone}>{count !== undefined ? count : money0(value || 0)}</strong>
      {sub ? <small>{sub}</small> : null}
    </div>
  );
}
function Ageing({ rows }: { rows: { label: string; amount: number; count: number }[] }) {
  const total = rows.reduce((s, r) => s + r.amount, 0);
  if (!total) return <p className="muted">Nothing outstanding.</p>;
  return (
    <table>
      <tbody>
        {rows.map((r) => (
          <tr key={r.label}>
            <td>{r.label}</td>
            <td className="num">{r.count}</td>
            <td className="num">{money0(r.amount)}</td>
          </tr>
        ))}
        <tr className="total">
          <td>Total</td>
          <td />
          <td className="num">{money0(total)}</td>
        </tr>
      </tbody>
    </table>
  );
}
function Check({ ok, text }: { ok: boolean; text: string }) {
  return <li className={ok ? "good" : "warn"}>{(ok ? "✓ " : "! ") + text}</li>;
}
