"use client";
import { useMemo, useState } from "react";
import type { LedgerData } from "@/lib/api";
import * as api from "@/lib/api";
import { outstanding, type Filter, gstSummary } from "@/lib/accounting";
import { allCategories } from "@/lib/categories";
import { money, monthLabel, paisa, type Invoice } from "@/lib/types";

type Gst = ReturnType<typeof gstSummary>;
const blank = { kind: "sale", invoice_no: "", invoice_date: new Date().toISOString().slice(0, 10), party: "", gstin: "", taxable: "", cgst: "", sgst: "", igst: "", total: "", category: "" };

export default function InvoicesTab({ data, gst, f, reload }: { data: LedgerData; gst: Gst; f: Filter; reload: () => Promise<LedgerData | null> }) {
  const [kind, setKind] = useState<"all" | "sale" | "purchase">("all");
  const [onlyDue, setOnlyDue] = useState(false);
  const [form, setForm] = useState<typeof blank | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const list = useMemo(
    () =>
      outstanding(
        data.invoices.filter((i) => i.invoice_date >= f.from! && i.invoice_date <= f.to! && (!f.entity || f.entity === "all" || i.entity === f.entity)),
        data.transactions,
      )
        .filter((o) => (kind === "all" || o.invoice.kind === kind) && (!onlyDue || o.due > 0))
        .sort((a, b) => b.invoice.invoice_date.localeCompare(a.invoice.invoice_date)),
    [data, f.from, f.to, f.entity, kind, onlyDue],
  );

  async function save() {
    if (!form) return;
    const taxable = paisa(form.taxable),
      cgst = paisa(form.cgst),
      sgst = paisa(form.sgst),
      igst = paisa(form.igst);
    const total = form.total ? paisa(form.total) : taxable + cgst + sgst + igst;
    if (!form.invoice_no.trim() || !form.party.trim() || !form.invoice_date) return setErr("Number, party and date are required.");
    if ([taxable, cgst, sgst, igst, total].some((v) => !Number.isFinite(v) || v < 0)) return setErr("Amounts must be positive numbers.");
    if (Math.abs(taxable + cgst + sgst + igst - total) > 100) return setErr("Taxable + GST must equal the total (±₹1).");
    setBusy(true);
    try {
      await api.upsert<Invoice>("invoices", [
        {
          kind: form.kind as Invoice["kind"],
          entity: "business",
          invoice_no: form.invoice_no.trim(),
          invoice_date: form.invoice_date,
          party: form.party.trim(),
          gstin: form.gstin.trim().toUpperCase() || null,
          taxable_paise: taxable,
          cgst_paise: cgst,
          sgst_paise: sgst,
          igst_paise: igst,
          total_paise: total,
          category: form.category || undefined,
          itc_status: "review",
          notes: "Entered manually",
          source_document_id: null,
        },
      ]);
      setForm(null);
      setErr("");
      await reload();
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy(false);
  }
  async function patch(id: string, p: Partial<Invoice>) {
    setBusy(true);
    await api.update("invoices", [id], p).catch((e) => alert(e.message));
    await reload();
    setBusy(false);
  }
  async function del(i: Invoice) {
    if (!confirm(`Delete ${i.invoice_no}? Linked bank entries will be unlinked.`)) return;
    setBusy(true);
    const linked = data.transactions.filter((t) => t.invoice_id === i.id).map((t) => t.id);
    if (linked.length) await api.update("transactions", linked, { invoice_id: null, tds_paise: 0 });
    await api.remove("invoices", [i.id]);
    await reload();
    setBusy(false);
  }

  return (
    <div className="stack">
      <div className="grid2">
        <div className="card">
          <h3>GST position (draft)</h3>
          <table>
            <tbody>
              <tr>
                <td>Taxable sales</td>
                <td className="num">{money(gst.taxableSales)}</td>
              </tr>
              <tr>
                <td>Output GST (CGST {money(gst.output.cgst)} · SGST {money(gst.output.sgst)} · IGST {money(gst.output.igst)})</td>
                <td className="num">{money(gst.outputTotal)}</td>
              </tr>
              <tr>
                <td>Input tax credit (CGST {money(gst.input.cgst)} · SGST {money(gst.input.sgst)} · IGST {money(gst.input.igst)})</td>
                <td className="num">− {money(gst.inputTotal)}</td>
              </tr>
              <tr className="total">
                <td>Net GST payable</td>
                <td className="num">{money(gst.netPayable)}</td>
              </tr>
              <tr>
                <td>GST paid from bank (category “GST payment”)</td>
                <td className="num">{money(gst.gstPaid)}</td>
              </tr>
            </tbody>
          </table>
          {gst.pendingReview > 0 && <p className="notice warn">{gst.pendingReview} purchase bills are still “review” for ITC. Mark them eligible after checking GSTR-2B.</p>}
        </div>
        <div className="card">
          <h3>Month-wise GST</h3>
          <table>
            <thead>
              <tr>
                <th>Month</th>
                <th className="num">Output</th>
                <th className="num">ITC</th>
                <th className="num">Net</th>
              </tr>
            </thead>
            <tbody>
              {gst.months.length === 0 && (
                <tr>
                  <td colSpan={4} className="muted">
                    No invoices in this period.
                  </td>
                </tr>
              )}
              {gst.months.map((m) => (
                <tr key={m.month}>
                  <td>{monthLabel(m.month)}</td>
                  <td className="num">{money(m.output)}</td>
                  <td className="num">{money(m.input)}</td>
                  <td className="num">{money(m.output - m.input)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card">
        <div className="toolbar">
          <select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
            <option value="all">Sales & purchases</option>
            <option value="sale">Sales invoices</option>
            <option value="purchase">Purchase bills</option>
          </select>
          <label className="check">
            <input type="checkbox" checked={onlyDue} onChange={(e) => setOnlyDue(e.target.checked)} /> Only unpaid
          </label>
          <span className="grow" />
          <button className="btn" onClick={() => setForm(form ? null : { ...blank })}>
            {form ? "Cancel" : "+ Add invoice"}
          </button>
        </div>
        {form && (
          <div className="formbox">
            <div className="grid4">
              <label>
                Type
                <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
                  <option value="sale">Sale (I issued)</option>
                  <option value="purchase">Purchase (I received)</option>
                </select>
              </label>
              <label>
                Invoice no.
                <input value={form.invoice_no} onChange={(e) => setForm({ ...form, invoice_no: e.target.value })} />
              </label>
              <label>
                Date
                <input type="date" value={form.invoice_date} onChange={(e) => setForm({ ...form, invoice_date: e.target.value })} />
              </label>
              <label>
                Party
                <input value={form.party} onChange={(e) => setForm({ ...form, party: e.target.value })} />
              </label>
              <label>
                Party GSTIN
                <input value={form.gstin} onChange={(e) => setForm({ ...form, gstin: e.target.value })} />
              </label>
              <label>
                Taxable ₹
                <input inputMode="decimal" value={form.taxable} onChange={(e) => setForm({ ...form, taxable: e.target.value })} />
              </label>
              <label>
                CGST ₹
                <input inputMode="decimal" value={form.cgst} onChange={(e) => setForm({ ...form, cgst: e.target.value })} />
              </label>
              <label>
                SGST ₹
                <input inputMode="decimal" value={form.sgst} onChange={(e) => setForm({ ...form, sgst: e.target.value })} />
              </label>
              <label>
                IGST ₹
                <input inputMode="decimal" value={form.igst} onChange={(e) => setForm({ ...form, igst: e.target.value })} />
              </label>
              <label>
                Total ₹ (optional)
                <input inputMode="decimal" value={form.total} onChange={(e) => setForm({ ...form, total: e.target.value })} />
              </label>
              <label>
                Category
                <select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
                  <option value="">{form.kind === "sale" ? "Sales" : "Purchases"}</option>
                  {allCategories().filter((c) => c.group === (form.kind === "sale" ? "Income" : "Expense")).map((c) => (
                    <option key={c.name}>{c.name}</option>
                  ))}
                </select>
              </label>
            </div>
            {err && <p className="notice error">{err}</p>}
            <button className="btn" disabled={busy} onClick={() => void save()}>
              Save invoice
            </button>
          </div>
        )}
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Type</th>
                <th>No.</th>
                <th>Party</th>
                <th className="num">Taxable</th>
                <th className="num">GST</th>
                <th className="num">Total</th>
                <th className="num">Due</th>
                <th>ITC</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.length === 0 && (
                <tr>
                  <td colSpan={10} className="muted">
                    No invoices in this period. Upload invoice PDFs or add one manually.
                  </td>
                </tr>
              )}
              {list.map(({ invoice: i, due }) => (
                <tr key={i.id} className={i.notes && /not|differ|could/i.test(i.notes) ? "flag" : ""}>
                  <td className="nowrap">{i.invoice_date}</td>
                  <td>
                    {i.kind === "sale" ? "Sale" : "Purchase"}
                    {i.commission ? <span className="tag">commission</span> : null}
                  </td>
                  <td>{i.invoice_no}</td>
                  <td title={i.notes || ""}>
                    {i.party}
                    {i.gstin ? <div className="small muted">{i.gstin}</div> : null}
                    {i.notes ? <div className="small warntext">{i.notes}</div> : null}
                  </td>
                  <td className="num">{money(i.taxable_paise)}</td>
                  <td className="num">{money(i.cgst_paise + i.sgst_paise + i.igst_paise)}</td>
                  <td className="num">{money(i.total_paise)}</td>
                  <td className={"num " + (due ? "out" : "in")}>{due ? money(due) : "Paid"}</td>
                  <td>
                    {i.kind === "purchase" ? (
                      <select value={i.itc_status} disabled={busy} onChange={(e) => void patch(i.id, { itc_status: e.target.value })}>
                        <option value="review">Review</option>
                        <option value="eligible">Eligible</option>
                        <option value="ineligible">Not eligible</option>
                      </select>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td className="nowrap">
                    {i.kind === "sale" ? (
                      <button className="link" disabled={busy} onClick={() => void patch(i.id, { commission: !i.commission })} title="Commission income vs sales">
                        {i.commission ? "→ sales" : "→ comm."}
                      </button>
                    ) : null}{" "}
                    <button className="icon" disabled={busy} onClick={() => void del(i)} title="Delete">
                      ✕
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
