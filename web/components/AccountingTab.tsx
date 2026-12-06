"use client";
import { useMemo, useState } from "react";
import type { LedgerData } from "@/lib/api";
import * as api from "@/lib/api";
import { accountName, balanceSheet, ledger, profitAndLoss, trialBalance, type AccountBalance, type Filter, type Posting } from "@/lib/accounting";
import { allCategories, categoryAccount } from "@/lib/categories";
import { money, paisa, type Entity, type Journal, type JournalLine } from "@/lib/types";

type View = "P&L" | "Balance Sheet" | "Trial Balance" | "Ledger" | "Journal";
const VIEWS: View[] = ["P&L", "Balance Sheet", "Trial Balance", "Ledger", "Journal"];

export default function AccountingTab({ data, postings, f, label, reload }: { data: LedgerData; postings: Posting[]; f: Filter; label: string; reload: () => Promise<LedgerData | null> }) {
  const [view, setView] = useState<View>("P&L");
  const pl = useMemo(() => profitAndLoss(postings, f), [postings, f]);
  const bs = useMemo(() => balanceSheet(postings, f), [postings, f]);
  const tb = useMemo(() => trialBalance(postings, f), [postings, f]);
  const allAccounts = useMemo(() => [...new Set([...postings.flatMap((p) => p.lines.map((l) => l.account)), ...allCategories().map((c) => categoryAccount(c.name))])].sort(), [postings]);
  const [account, setAccount] = useState("");
  const acct = account || tb.find((a) => a.account.startsWith("asset:Bank"))?.account || tb[0]?.account || "";

  return (
    <div className="card">
      <nav className="subtabs">
        {VIEWS.map((v) => (
          <button key={v} className={v === view ? "active" : ""} onClick={() => setView(v)}>
            {v}
          </button>
        ))}
      </nav>

      {view === "P&L" && (
        <div className="statement">
          <h3>Profit & Loss — {label}</h3>
          <Section title="Income" rows={pl.income} total={pl.totalIncome} />
          <Section title="Expenses" rows={pl.expense} total={pl.totalExpense} />
          <Line strong label="Profit before tax" value={pl.profitBeforeTax} />
          {pl.tax.map((a) => (
            <Line key={a.account} label={a.name} value={a.balance} />
          ))}
          <Line strong big label={pl.netProfit >= 0 ? "Net profit" : "Net loss"} value={pl.netProfit} />
          <p className="small muted">Transfers between your own accounts, card bill payments, investments and loans are kept out of profit. Uncategorised entries sit in Suspense on the balance sheet until reviewed.</p>
        </div>
      )}

      {view === "Balance Sheet" && (
        <div className="statement">
          <h3>Balance Sheet as on {f.to}</h3>
          <div className="grid2">
            <div>
              <Section title="Assets" rows={bs.assets.filter((a) => a.balance)} total={bs.totalAssets} />
            </div>
            <div>
              <Section title="Liabilities" rows={bs.liabilities.filter((a) => a.balance)} total={bs.totalLiabilities} />
              <Section title="Capital & reserves" rows={[...bs.equity, { account: "pl", name: "Profit & loss (accumulated)", balance: bs.retainedEarnings } as AccountBalance]} total={bs.totalEquity} />
              <Line strong label="Total liabilities & capital" value={bs.totalLiabilities + bs.totalEquity} />
            </div>
          </div>
          <p className={bs.difference ? "notice error" : "small good"}>{bs.difference ? `Out of balance by ${money(bs.difference)}` : "✓ Balanced"}</p>
        </div>
      )}

      {view === "Trial Balance" && (
        <div className="table-wrap">
          <h3>Trial Balance — {label}</h3>
          <table>
            <thead>
              <tr>
                <th>Account</th>
                <th>Type</th>
                <th className="num">Debit</th>
                <th className="num">Credit</th>
              </tr>
            </thead>
            <tbody>
              {tb.filter((a) => a.debit !== a.credit).map((a) => {
                const net = a.debit - a.credit;
                return (
                  <tr key={a.account} className="clickable" onClick={() => (setAccount(a.account), setView("Ledger"))}>
                    <td>{a.name}</td>
                    <td className="small muted">{a.type}</td>
                    <td className="num">{net > 0 ? money(net) : ""}</td>
                    <td className="num">{net < 0 ? money(-net) : ""}</td>
                  </tr>
                );
              })}
              <tr className="total">
                <td>Total</td>
                <td />
                <td className="num">{money(tb.reduce((s, a) => s + Math.max(0, a.debit - a.credit), 0))}</td>
                <td className="num">{money(tb.reduce((s, a) => s + Math.max(0, a.credit - a.debit), 0))}</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}

      {view === "Ledger" && <LedgerView postings={postings} f={f} account={acct} accounts={tb.map((a) => a.account)} onChange={setAccount} />}

      {view === "Journal" && <JournalView data={data} postings={postings} f={f} accounts={allAccounts} reload={reload} />}
    </div>
  );
}

function Section({ title, rows, total }: { title: string; rows: { account: string; name: string; balance: number }[]; total: number }) {
  return (
    <div className="section">
      <h4>{title}</h4>
      {rows.length === 0 && <p className="muted small">None</p>}
      {rows.map((a) => (
        <Line key={a.account} label={a.name} value={a.balance} />
      ))}
      <Line strong label={"Total " + title.toLowerCase()} value={total} />
    </div>
  );
}
function Line({ label, value, strong, big }: { label: string; value: number; strong?: boolean; big?: boolean }) {
  return (
    <div className={"line" + (strong ? " strong" : "") + (big ? " big" : "")}>
      <span>{label}</span>
      <span className={value < 0 ? "out" : ""}>{money(value)}</span>
    </div>
  );
}

function LedgerView({ postings, f, account, accounts, onChange }: { postings: Posting[]; f: Filter; account: string; accounts: string[]; onChange: (a: string) => void }) {
  const l = useMemo(() => (account ? ledger(postings, account, f) : null), [postings, account, f]);
  return (
    <div>
      <div className="toolbar">
        <select value={account} onChange={(e) => onChange(e.target.value)}>
          {accounts.map((a) => (
            <option key={a} value={a}>
              {accountName(a)} ({a.split(":")[0]})
            </option>
          ))}
        </select>
      </div>
      {l && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Narration</th>
                <th className="num">Debit</th>
                <th className="num">Credit</th>
                <th className="num">Balance</th>
              </tr>
            </thead>
            <tbody>
              <tr className="total">
                <td colSpan={4}>Opening balance</td>
                <td className="num">{money(l.opening)}</td>
              </tr>
              {l.rows.slice(-500).map((r, i) => (
                <tr key={r.id + i}>
                  <td className="nowrap">{r.date}</td>
                  <td className="desc">{r.memo}</td>
                  <td className="num">{r.debit ? money(r.debit) : ""}</td>
                  <td className="num">{r.credit ? money(r.credit) : ""}</td>
                  <td className="num">{money(r.balance)}</td>
                </tr>
              ))}
              <tr className="total">
                <td colSpan={4}>Closing balance</td>
                <td className="num">{money(l.closing)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function JournalView({ data, postings, f, accounts, reload }: { data: LedgerData; postings: Posting[]; f: Filter; accounts: string[]; reload: () => Promise<LedgerData | null> }) {
  const todayIso = new Date().toISOString().slice(0, 10);
  const [date, setDate] = useState(f.to && f.to < todayIso ? f.to : todayIso);
  const [memo, setMemo] = useState("");
  const [entity, setEntity] = useState<Entity>("business");
  const [lines, setLines] = useState([
    { account: "", dr: "", cr: "" },
    { account: "", dr: "", cr: "" },
  ]);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [onlyManual, setOnlyManual] = useState(true);
  const reversed = new Set(data.journals.map((j) => j.reversal_of).filter(Boolean));
  const closed = new Set(data.settings.closed_months || []);
  const dr = lines.reduce((s, l) => s + (paisa(l.dr) || 0), 0);
  const cr = lines.reduce((s, l) => s + (paisa(l.cr) || 0), 0);
  const shown = postings.filter((p) => (!onlyManual || p.source === "manual") && (!f.from || p.date >= f.from) && (!f.to || p.date <= f.to) && (!f.entity || f.entity === "all" || p.entity === f.entity)).slice(-300).reverse();

  async function post(j: Omit<Journal, "id">) {
    setBusy(true);
    try {
      await api.upsert<Journal>("journals", [{ ...j, id: crypto.randomUUID() }]);
      await reload();
    } finally {
      setBusy(false);
    }
  }
  async function submit() {
    setErr("");
    const clean: JournalLine[] = [];
    for (const l of lines) {
      if (!l.account && !l.dr && !l.cr) continue;
      const d = l.dr ? paisa(l.dr) : 0,
        c = l.cr ? paisa(l.cr) : 0;
      if (!l.account) return setErr("Choose an account on every line.");
      if (!/^(asset|liability|equity|income|expense):\S/.test(l.account)) return setErr(`"${l.account}" must start with asset:, liability:, equity:, income: or expense:`);
      if (!Number.isFinite(d) || !Number.isFinite(c) || d < 0 || c < 0 || (d > 0) === (c > 0)) return setErr("Each line needs either a debit or a credit (positive).");
      clean.push({ account: l.account, debit_paise: d, credit_paise: c });
    }
    if (clean.length < 2) return setErr("At least two lines are needed.");
    if (new Set(clean.map((l) => l.account)).size < 2) return setErr("Use at least two different accounts.");
    if (dr !== cr) return setErr(`Debits ${money(dr)} and credits ${money(cr)} must be equal.`);
    if (!memo.trim()) return setErr("Add a narration.");
    if (closed.has(date.slice(0, 7))) return setErr("That month is closed.");
    await post({ date, memo: memo.trim(), entity, lines: clean, reversal_of: null });
    setMemo("");
    setLines([
      { account: "", dr: "", cr: "" },
      { account: "", dr: "", cr: "" },
    ]);
  }
  async function reverse(j: Journal) {
    if (reversed.has(j.id) || j.reversal_of) return;
    const today = new Date().toISOString().slice(0, 10);
    if (closed.has(today.slice(0, 7))) return alert("The current month is closed.");
    if (!confirm("Post a reversal of this journal dated today?")) return;
    await post({ date: today, memo: "Reversal: " + j.memo, entity: j.entity, lines: j.lines.map((l) => ({ account: l.account, debit_paise: l.credit_paise, credit_paise: l.debit_paise })), reversal_of: j.id });
  }

  return (
    <div className="stack">
      <div className="formbox">
        <h4>New adjustment journal</h4>
        <p className="small muted">Use for opening balances, depreciation, cash expenses, loans, capital introduced, corrections. Posted journals can’t be edited — reverse them instead.</p>
        <div className="grid4">
          <label>
            Date
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
          <label className="span2">
            Narration
            <input value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="e.g. Cash paid for stationery" />
          </label>
          <label>
            Book
            <select value={entity} onChange={(e) => setEntity(e.target.value as Entity)}>
              <option value="business">Business</option>
              <option value="personal">Personal</option>
            </select>
          </label>
        </div>
        <datalist id="all-accounts">
          {accounts.map((a) => (
            <option key={a} value={a} />
          ))}
          <option value="asset:Cash in hand" />
          <option value="asset:Fixed assets" />
          <option value="expense:Depreciation" />
        </datalist>
        {lines.map((l, i) => (
          <div className="jline" key={i}>
            <input list="all-accounts" placeholder="type:Account name (e.g. expense:Rent)" value={l.account} onChange={(e) => setLines(lines.map((x, k) => (k === i ? { ...x, account: e.target.value } : x)))} />
            <input placeholder="Debit ₹" inputMode="decimal" value={l.dr} onChange={(e) => setLines(lines.map((x, k) => (k === i ? { ...x, dr: e.target.value } : x)))} />
            <input placeholder="Credit ₹" inputMode="decimal" value={l.cr} onChange={(e) => setLines(lines.map((x, k) => (k === i ? { ...x, cr: e.target.value } : x)))} />
          </div>
        ))}
        <div className="row gap">
          <button className="link" onClick={() => setLines([...lines, { account: "", dr: "", cr: "" }])}>
            + line
          </button>
          <span className={dr === cr ? "good small" : "warntext small"}>
            Dr {money(dr)} · Cr {money(cr)}
          </span>
          <span className="grow" />
          <button className="btn" disabled={busy} onClick={() => void submit()}>
            Post journal
          </button>
        </div>
        {err && <p className="notice error">{err}</p>}
      </div>
      <label className="check">
        <input type="checkbox" checked={onlyManual} onChange={(e) => setOnlyManual(e.target.checked)} /> Show only manual journals (untick to see every automatic entry)
      </label>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th>Narration</th>
              <th>Account</th>
              <th className="num">Debit</th>
              <th className="num">Credit</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 && (
              <tr>
                <td colSpan={6} className="muted">
                  No journals in this period.
                </td>
              </tr>
            )}
            {shown.map((p) =>
              p.lines.map((l, i) => (
                <tr key={p.id + i} className={i === 0 ? "jtop" : ""}>
                  <td className="nowrap">{i === 0 ? p.date : ""}</td>
                  <td className="desc">{i === 0 ? p.memo : ""}</td>
                  <td>{accountName(l.account)}</td>
                  <td className="num">{l.debit_paise ? money(l.debit_paise) : ""}</td>
                  <td className="num">{l.credit_paise ? money(l.credit_paise) : ""}</td>
                  <td>
                    {i === 0 && p.source === "manual" && !p.reversal_of && !reversed.has(p.id) ? (
                      <button className="link" onClick={() => void reverse(p)} disabled={busy}>
                        reverse
                      </button>
                    ) : i === 0 && reversed.has(p.id) ? (
                      <span className="small muted">reversed</span>
                    ) : null}
                  </td>
                </tr>
              )),
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
