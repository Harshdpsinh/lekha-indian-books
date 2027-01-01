// Upload pipeline: store the original, read it, and turn it into ledger records.
import * as api from "./api";
import type { LedgerData } from "./api";
import { identifyDocument, tabularPreview } from "./auto-document";
import { extractInvoice } from "./auto-invoice";
import { learnedCategory, suggestCategory } from "./categories";
import { suggestLinks } from "./matching";
import { OWNER_ID } from "./owner";
import { parsePdf } from "./pdf-transactions";
import { unlockPdf } from "./pdf-unlock";
import { fingerprintAll, parseStatement, type ImportRow } from "./processing";
import type { Doc, DocKind, Entity, Invoice, Transaction } from "./types";

export type UploadOptions = {
  month: string; // YYYY-MM chosen in the Upload section
  kind: DocKind | "auto";
  entity: Entity | "auto";
  account: string; // "" = auto
  invoiceKind: "auto" | "sale" | "purchase";
  password: string;
  remember: boolean;
};

export type UploadResult = { file: string; ok: boolean; status: string; details: string[]; needPassword?: boolean };

async function sha256(bytes: ArrayBuffer) {
  const h = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(h), (b) => b.toString(16).padStart(2, "0")).join("");
}

const MAX = 20 * 1024 * 1024;

export async function ingestFile(file: File, opt: UploadOptions, data: LedgerData, savedPasswords: string[]): Promise<UploadResult> {
  const details: string[] = [];
  const name = file.name;
  if (file.size > MAX) return { file: name, ok: false, status: "Too large (max 20 MB)", details };
  const lower = name.toLowerCase();
  const isPdf = lower.endsWith(".pdf");
  if (!/\.(pdf|csv|xlsx)$/.test(lower)) return { file: name, ok: false, status: "Unsupported file type (use PDF, CSV or XLSX)", details };
  if ((data.settings.closed_months || []).includes(opt.month)) return { file: name, ok: false, status: `${opt.month} is closed. Reopen it in Settings to add documents.`, details };

  const bytes = await file.arrayBuffer();
  const hash = await sha256(bytes);
  const dup = data.documents.find((d) => d.file_hash === hash);
  if (dup) return { file: name, ok: true, status: `Already uploaded (${dup.month}) — skipped`, details };

  // 1. Read text.
  let text = "";
  let password = "";
  if (isPdf) {
    try {
      const u = await unlockPdf(file, [opt.password, ...savedPasswords]);
      text = u.text;
      password = u.password;
      details.push(u.encrypted ? `Unlocked PDF (${u.pages} pages)` : `PDF read (${u.pages} pages)`);
      if (password && opt.remember && password === opt.password && !savedPasswords.includes(password)) {
        try {
          await api.vault("save", password);
          savedPasswords.push(password);
          details.push("Password saved (encrypted)");
        } catch (e) {
          details.push(String((e as Error).message));
        }
      }
    } catch (e) {
      const msg = String((e as Error).message || e);
      if (msg.startsWith("PASSWORD_REQUIRED")) return { file: name, ok: false, status: "Password needed — type it above and upload again", details, needPassword: true };
      return { file: name, ok: false, status: "Could not open PDF: " + msg, details };
    }
  } else {
    try {
      text = await tabularPreview(file);
    } catch {
      /* preview is best-effort */
    }
  }
  if (isPdf && text.trim().length < 20) details.push("Very little text found — this may be a scanned image (OCR not yet supported).");

  // 2. What is it?
  const found = identifyDocument(name, text, data.settings);
  const kind: DocKind = opt.kind === "auto" ? (found.kind === "other" && !isPdf ? "bank" : found.kind) : opt.kind;
  const entity: Entity = opt.entity === "auto" ? found.entity : opt.entity;
  const account = (opt.account.trim() || found.account || name.replace(/\.[a-z]+$/i, "")).slice(0, 60);

  // 3. Store the original privately.
  const id = crypto.randomUUID();
  const storage_path = `${OWNER_ID}/${opt.month}/${id}-${name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-120)}`;
  try {
    await api.uploadFile(storage_path, file);
  } catch (e) {
    return { file: name, ok: false, status: "Saving the file failed: " + (e as Error).message, details };
  }
  const doc: Partial<Doc> = {
    id,
    name,
    storage_path,
    kind,
    month: opt.month,
    size_bytes: file.size,
    file_hash: hash,
    entity,
    account_label: kind === "bank" || kind === "credit_card" ? account : null,
    status: "stored",
    error: null,
    issues: [],
  };

  try {
    // 4a. Statements → transactions.
    if (kind === "bank" || kind === "credit_card") {
      const parsed = isPdf ? await parsePdf(file, kind, password) : { ...(await parseStatement(file)), format: "table", opening_paise: null, closing_paise: null };
      const rows: ImportRow[] = parsed.rows;
      const issues = parsed.issues.filter((x) => !/^(Review PDF transaction directions|PDF table interpretation requires)/.test(x));
      if (!rows.length) {
        doc.status = "needs-review";
        doc.issues = issues.length ? issues : ["No transactions recognised."];
        doc.error = doc.issues[0];
        await api.upsert<Doc>("documents", [doc]);
        return { file: name, ok: false, status: "Stored, but no transactions recognised", details: [...details, ...doc.issues] };
      }
      const fps = await fingerprintAll(rows, account);
      const learned = data.settings.learned || {};
      const txns: Partial<Transaction>[] = rows.map((r, i) => ({
        fingerprint: fps[i],
        account_label: account,
        account_kind: kind,
        entity,
        txn_date: r.txn_date,
        description: r.description.slice(0, 300),
        amount_paise: r.amount_paise,
        direction: r.direction,
        reference: r.reference,
        balance_paise: r.balance_paise ?? null,
        category: learnedCategory(r.description, learned) || suggestCategory(r),
        source_document_id: id,
        reviewed: false,
        invoice_id: null,
        tds_paise: 0,
      }));
      const months = [...new Set(rows.map((r) => r.txn_date.slice(0, 7)))].sort();
      if (!months.includes(opt.month)) issues.push(`Transactions are dated ${months[0]}${months.length > 1 ? " to " + months[months.length - 1] : ""}, not ${opt.month}. They are filed by their own dates.`);
      if (parsed.opening_paise != null && parsed.closing_paise != null) {
        const net = rows.reduce((sum, r) => sum + (r.direction === "credit" ? r.amount_paise : -r.amount_paise), 0);
        const expected = kind === "credit_card" ? parsed.opening_paise - net : parsed.opening_paise + net;
        // Card statements print the amount due rounded to the rupee.
        const tolerance = kind === "credit_card" ? 100 : 0;
        if (Math.abs(expected - parsed.closing_paise) > tolerance) {
          // Figures that do not reconcile are never saved; the file stays for review.
          doc.status = "needs-review";
          doc.issues = [
            `Balance check failed: opening + movements = ₹${(expected / 100).toLocaleString("en-IN")} but statement closing is ₹${(parsed.closing_paise / 100).toLocaleString("en-IN")}. Nothing was imported from this file.`,
            ...issues,
          ];
          doc.error = doc.issues[0];
          await api.upsert<Doc>("documents", [doc]);
          return { file: name, ok: false, status: "Stored, not imported: balance check failed", details: [...details, ...doc.issues] };
        }
        details.push("✓ Balance check passed (opening + movements = closing)");
      } else issues.push("Opening or closing balance not found, so the rows could not be checked against the statement.");
      const saved = await api.upsert<Transaction>("transactions", txns, true);
      doc.rows = saved.inserted;
      doc.opening_paise = parsed.opening_paise ?? null;
      doc.closing_paise = parsed.closing_paise ?? null;
      doc.issues = issues;
      doc.status = issues.some((x) => /skipped|ambiguous|failed|unrecognized|did not match|could not be checked/i.test(x)) ? "needs-review" : "imported";
      doc.error = issues[0] || null;
      await api.upsert<Doc>("documents", [doc]);
      const uncategorised = txns.filter((t) => t.category === "Uncategorised").length;
      return {
        file: name,
        ok: true,
        status: `${kind === "credit_card" ? "Card" : "Bank"} statement · ${account} · ${saved.inserted} new transactions${saved.skipped ? `, ${saved.skipped} already present` : ""}`,
        details: [...details, ...(uncategorised ? [`${uncategorised} need a category — choose it below`] : []), ...issues],
      };
    }

    // 4b. Invoices.
    if (kind === "invoice") {
      const parsed = extractInvoice(text, data.settings);
      if (!parsed) {
        doc.status = "needs-review";
        doc.issues = ["Invoice details not found — add it manually in Dashboard → Invoices."];
        doc.error = doc.issues[0];
        await api.upsert<Doc>("documents", [doc]);
        return { file: name, ok: false, status: "Stored, invoice details not recognised", details: [...details, ...doc.issues] };
      }
      const { issues, needs_review, ...inv } = parsed;
      if (needs_review) {
        // Do not save figures that do not add up; the user enters or corrects them.
        doc.status = "needs-review";
        doc.issues = [
          ...issues,
          `Read as: ${inv.invoice_no} · ${inv.party} · taxable ₹${(inv.taxable_paise / 100).toLocaleString("en-IN")} · GST ₹${((inv.cgst_paise + inv.sgst_paise + inv.igst_paise) / 100).toLocaleString("en-IN")} · total ₹${(inv.total_paise / 100).toLocaleString("en-IN")}. Not saved — add it in Dashboard → Invoices.`,
        ];
        doc.error = doc.issues[0];
        await api.upsert<Doc>("documents", [doc]);
        return { file: name, ok: false, status: "Stored, invoice needs review (not saved)", details: [...details, ...doc.issues] };
      }
      const record: Partial<Invoice> = {
        ...inv,
        kind: opt.invoiceKind === "auto" ? inv.kind : opt.invoiceKind,
        entity: opt.entity === "auto" ? "business" : entity,
        itc_status: "review",
        source_document_id: id,
        notes: issues.length ? issues.join(" ") : null,
      };
      const saved = await api.upsert<Invoice>("invoices", [record], true);
      if (saved.skipped) issues.unshift(`Invoice ${inv.invoice_no} already exists for this party, so this copy was not saved.`);
      doc.status = issues.length ? "needs-review" : "imported";
      doc.issues = issues;
      doc.error = issues[0] || null;
      doc.rows = saved.inserted;
      await api.upsert<Doc>("documents", [doc]);
      const label = record.kind === "sale" ? "Sales invoice" : "Purchase bill";
      return {
        file: name,
        ok: true,
        status: saved.skipped
          ? `${label} ${inv.invoice_no} is already recorded for this party — not saved again. Delete the old one in Dashboard → Invoices to replace it.`
          : `${label} ${inv.invoice_no} · ${inv.party} · ₹${(inv.total_paise / 100).toLocaleString("en-IN")}`,
        details: [...details, ...issues],
      };
    }

    doc.status = "stored";
    doc.issues = ["Stored for your records; not a statement or invoice."];
    await api.upsert<Doc>("documents", [doc]);
    return { file: name, ok: true, status: "Stored (not a statement or invoice)", details };
  } catch (e) {
    doc.status = "needs-review";
    doc.error = String((e as Error).message || e);
    doc.issues = [doc.error];
    await api.upsert<Doc>("documents", [doc]).catch(() => undefined);
    return { file: name, ok: false, status: "Stored; reading failed: " + doc.error, details };
  }
}

/** After uploads: link receipts/payments to invoices where the match is unambiguous. */
export async function autoLink(data: LedgerData) {
  const links = suggestLinks(data.invoices, data.transactions);
  for (const l of links) await api.update("transactions", [l.transaction_id], { invoice_id: l.invoice_id, tds_paise: l.tds_paise });
  return links.length;
}
