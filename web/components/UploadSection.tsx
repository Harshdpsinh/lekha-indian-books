"use client";
import { useMemo, useRef, useState } from "react";
import type { LedgerData } from "@/lib/api";
import * as api from "@/lib/api";
import { autoLink, ingestFile, type UploadOptions, type UploadResult } from "@/lib/ingest";
import { money, monthLabel } from "@/lib/types";
import { statementCheck } from "@/lib/accounting";
import ReviewQueue from "./ReviewQueue";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export default function UploadSection({ data, reload }: { data: LedgerData; reload: () => Promise<LedgerData | null> }) {
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [mon, setMon] = useState(now.getMonth() + 1);
  const [opt, setOpt] = useState<Omit<UploadOptions, "month">>({ kind: "auto", entity: "auto", account: "", invoiceKind: "auto", password: "", remember: true });
  const [busy, setBusy] = useState("");
  const [results, setResults] = useState<UploadResult[]>([]);
  const [drag, setDrag] = useState(false);
  const [showMore, setShowMore] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const month = `${year}-${String(mon).padStart(2, "0")}`;
  const closed = (data.settings.closed_months || []).includes(month);
  const years = Array.from({ length: 8 }, (_, i) => now.getFullYear() + 1 - i);
  const docs = useMemo(() => data.documents.filter((d) => d.month === month).sort((a, b) => (b.created_at || "").localeCompare(a.created_at || "")), [data.documents, month]);
  const accounts = useMemo(() => [...new Set(data.transactions.map((t) => t.account_label))].sort(), [data.transactions]);
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    data.documents.forEach((d) => m.set(d.month, (m.get(d.month) || 0) + 1));
    return m;
  }, [data.documents]);

  async function run(files: File[]) {
    if (!files.length || busy) return;
    setResults([]);
    let saved: string[] = [];
    try {
      saved = (await api.vault("list")).passwords || [];
    } catch {
      /* vault optional */
    }
    let current = data;
    const out: UploadResult[] = [];
    for (let i = 0; i < files.length; i++) {
      setBusy(`Reading ${files[i].name} (${i + 1} of ${files.length})…`);
      const r = await ingestFile(files[i], { ...opt, month }, current, saved).catch((e) => ({ file: files[i].name, ok: false, status: String(e?.message || e), details: [] }) as UploadResult);
      out.push(r);
      setResults([...out]);
      // Refresh so the next file sees new duplicates / documents.
      current = (await reload()) || current;
    }
    setBusy("Matching receipts and payments to invoices…");
    try {
      const n = await autoLink(current);
      if (n) {
        out.push({ file: "Matching", ok: true, status: `${n} bank entries linked to invoices automatically`, details: [] });
        setResults([...out]);
        await reload();
      }
    } catch {
      /* matching is best-effort */
    }
    setBusy("");
    if (input.current) input.current.value = "";
  }

  /** Reads stored files again with the current reader and replaces what was read from them before. */
  async function reprocess(list: LedgerData["documents"]) {
    if (!list.length || busy) return;
    const what = list.length === 1 ? `"${list[0].name}"` : `all ${list.length} files in ${monthLabel(month)}`;
    if (!confirm(`Read ${what} again? Entries read from ${list.length === 1 ? "it" : "them"} before are replaced by what Lekha reads now.`)) return;
    setResults([]);
    let saved: string[] = [];
    try {
      saved = (await api.vault("list")).passwords || [];
    } catch {
      /* vault optional */
    }
    const out: UploadResult[] = [];
    let current = data;
    for (let i = 0; i < list.length; i++) {
      const d = list[i];
      setBusy(`Reading ${d.name} again (${i + 1} of ${list.length})…`);
      let file: File;
      try {
        const blob = await api.downloadFile(d.storage_path);
        file = new File([blob], d.name, { type: blob.type });
      } catch (e) {
        out.push({ file: d.name, ok: false, status: "Could not open the stored file, so nothing was changed: " + (e as Error).message, details: [] });
        setResults([...out]);
        continue;
      }
      try {
        await api.deleteDocument(d.id);
        current = (await reload()) || current;
      } catch (e) {
        out.push({ file: d.name, ok: false, status: "Could not replace the old entries, so nothing was changed: " + (e as Error).message, details: [] });
        setResults([...out]);
        continue;
      }
      const r = await ingestFile(file, { kind: "auto", entity: "auto", account: "", invoiceKind: "auto", password: "", remember: false, month: d.month }, current, saved).catch(
        (e) => ({ file: d.name, ok: false, status: `The old entries were removed but reading failed (${String(e?.message || e)}). Upload ${d.name} again.`, details: [] }) as UploadResult,
      );
      out.push(r);
      setResults([...out]);
      current = (await reload()) || current;
    }
    setBusy("");
  }

  async function removeDoc(id: string, name: string) {
    if (!confirm(`Delete "${name}" and everything read from it?`)) return;
    setBusy("Deleting…");
    try {
      await api.deleteDocument(id);
      await reload();
    } catch (e) {
      alert((e as Error).message);
    }
    setBusy("");
  }

  return (
    <section className="stack">
      <div className="card">
        <h2>Upload documents</h2>
        <p className="muted">Choose the month, then drop your bank statements, credit card bills and invoices (PDF, or CSV/XLSX exports). Everything else is done automatically.</p>
        <div className="period">
          <label>
            Month
            <select value={mon} onChange={(e) => setMon(Number(e.target.value))}>
              {MONTHS.map((m, i) => (
                <option key={m} value={i + 1}>
                  {m}
                </option>
              ))}
            </select>
          </label>
          <label>
            Year
            <select value={year} onChange={(e) => setYear(Number(e.target.value))}>
              {years.map((y) => (
                <option key={y}>{y}</option>
              ))}
            </select>
          </label>
          <div className="month-strip" aria-label="Months with uploads">
            {MONTHS.map((m, i) => {
              const key = `${year}-${String(i + 1).padStart(2, "0")}`;
              const n = counts.get(key) || 0;
              return (
                <button key={m} className={"chip" + (i + 1 === mon ? " active" : "") + (n ? " has" : "")} onClick={() => setMon(i + 1)} title={n ? `${n} documents` : "No documents"}>
                  {m}
                  {n ? <b>{n}</b> : null}
                </button>
              );
            })}
          </div>
        </div>

        {closed ? (
          <p className="notice warn">{monthLabel(month)} is closed. Reopen it in Settings to add documents.</p>
        ) : (
          <div
            className={"drop" + (drag ? " over" : "") + (busy ? " busy" : "")}
            onDragOver={(e) => {
              e.preventDefault();
              setDrag(true);
            }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDrag(false);
              void run(Array.from(e.dataTransfer.files));
            }}
            onClick={() => !busy && input.current?.click()}
            role="button"
            tabIndex={0}
          >
            <input ref={input} type="file" multiple accept=".pdf,.csv,.xlsx" hidden onChange={(e) => void run(Array.from(e.target.files || []))} />
            <div className="drop-icon">⬆</div>
            <strong>{busy || `Drop files for ${monthLabel(month)} here, or click to choose`}</strong>
            <span className="muted">PDF · CSV · XLSX · up to 20 MB each</span>
          </div>
        )}

        <div className="row wrap gap">
          <label className="grow">
            PDF password (if the file is locked)
            <input type="password" value={opt.password} onChange={(e) => setOpt({ ...opt, password: e.target.value })} placeholder="Saved passwords are tried first" autoComplete="off" />
          </label>
          <label className="check">
            <input type="checkbox" checked={opt.remember} onChange={(e) => setOpt({ ...opt, remember: e.target.checked })} /> Remember password (encrypted)
          </label>
          <button className="link" onClick={() => setShowMore(!showMore)}>
            {showMore ? "Hide options" : "More options"}
          </button>
        </div>
        {showMore && (
          <div className="grid4">
            <label>
              Document type
              <select value={opt.kind} onChange={(e) => setOpt({ ...opt, kind: e.target.value as UploadOptions["kind"] })}>
                <option value="auto">Detect automatically</option>
                <option value="bank">Bank statement</option>
                <option value="credit_card">Credit card bill</option>
                <option value="invoice">Invoice</option>
                <option value="other">Other (just store)</option>
              </select>
            </label>
            <label>
              Book
              <select value={opt.entity} onChange={(e) => setOpt({ ...opt, entity: e.target.value as UploadOptions["entity"] })}>
                <option value="auto">Detect automatically</option>
                <option value="business">Business</option>
                <option value="personal">Personal</option>
              </select>
            </label>
            <label>
              Account name
              <input list="accounts" value={opt.account} onChange={(e) => setOpt({ ...opt, account: e.target.value })} placeholder="Auto (e.g. HDFC •1234)" />
              <datalist id="accounts">
                {accounts.map((a) => (
                  <option key={a} value={a} />
                ))}
              </datalist>
            </label>
            <label>
              Invoice is a
              <select value={opt.invoiceKind} onChange={(e) => setOpt({ ...opt, invoiceKind: e.target.value as UploadOptions["invoiceKind"] })}>
                <option value="auto">Detect automatically</option>
                <option value="sale">Sale (I issued it)</option>
                <option value="purchase">Purchase (I received it)</option>
              </select>
            </label>
          </div>
        )}

        {results.length > 0 && (
          <ul className="results">
            {results.map((r, i) => (
              <li key={i} className={r.ok ? "ok" : "bad"}>
                <b>{r.file}</b> — {r.status}
                {r.details.length > 0 && (
                  <ul>
                    {r.details.map((d, j) => (
                      <li key={j}>{d}</li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {results.length > 0 && !busy && <ReviewQueue data={data} reload={reload} title="Choose categories for entries Lekha could not place" />}

      <div className="card">
        <div className="row-between">
          <h3>Documents filed under {monthLabel(month)}</h3>
          {docs.length > 0 && (
            <button className="btn ghost" onClick={() => void reprocess(docs)} disabled={!!busy || closed} title="Read every file of this month again with the current reader">
              Read all again
            </button>
          )}
        </div>
        {docs.length === 0 ? (
          <p className="muted">Nothing uploaded for this month yet.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>File</th>
                  <th>Type</th>
                  <th>Account / book</th>
                  <th>Records</th>
                  <th>Balance check</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {docs.map((d) => {
                  const chk = statementCheck(d, data.transactions);
                  return (
                    <tr key={d.id}>
                      <td>
                        <button className="link" onClick={() => void api.downloadFile(d.storage_path).then((b) => window.open(URL.createObjectURL(b)))}>
                          {d.name}
                        </button>
                      </td>
                      <td>{({ bank: "Bank statement", credit_card: "Card bill", invoice: "Invoice" } as Record<string, string>)[d.kind] || "Other"}</td>
                      <td>
                        {d.account_label || "—"} <span className="tag">{d.entity || "unassigned"}</span>
                      </td>
                      <td>{d.rows ?? "—"}</td>
                      <td>
                        {chk ? (
                          chk.ok ? (
                            <span className="good">✓ {money(chk.closing)}</span>
                          ) : (
                            <span className="badtext" title={`Expected closing ${money(chk.expected)}`}>
                              off by {money(chk.difference)}
                            </span>
                          )
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td>
                        <span className={"status " + d.status}>{d.status}</span>
                        {d.error ? <div className="small muted">{d.error}</div> : null}
                      </td>
                      <td>
                        <button className="icon" title="Read this file again" aria-label={`Read ${d.name} again`} onClick={() => void reprocess([d])} disabled={!!busy || closed}>
                          ↻
                        </button>
                        <button className="icon" title="Delete document and its records" aria-label={`Delete ${d.name}`} onClick={() => void removeDoc(d.id, d.name)} disabled={!!busy}>
                          ✕
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
