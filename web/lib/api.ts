// Browser client for the private ledger API. No data is kept in localStorage.
import { setCustomCategories } from "./categories";
import type { Doc, Invoice, Journal, Settings, Transaction } from "./types";

export type LedgerData = {
  transactions: Transaction[];
  invoices: Invoice[];
  documents: Doc[];
  journals: Journal[];
  settings: Settings;
};

async function call<T>(body: unknown): Promise<T> {
  const r = await fetch("/api/ledger", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
    credentials: "same-origin",
  });
  let j: any;
  try {
    j = await r.json();
  } catch {
    throw new Error("Server returned an invalid response (" + r.status + ")");
  }
  if (!r.ok || j.error) throw new Error(j.error?.message || "Request failed");
  return j.data as T;
}

export const SETTINGS_ID = "owner-settings";

export async function session() {
  return call<{ mode: "blob" | "local" | "unconfigured"; authorized: boolean }>({ action: "session" });
}

export async function loadAll(): Promise<LedgerData> {
  const d = await call<Record<string, any[]>>({ action: "load" });
  const settings = (d.settings || []).find((s) => s.id === SETTINGS_ID) || {};
  setCustomCategories(settings.custom_categories);
  return {
    transactions: d.transactions || [],
    invoices: d.invoices || [],
    documents: d.documents || [],
    journals: d.journals || [],
    settings: { business_name: "", gstin: "", personal_name: "", ...settings, id: SETTINGS_ID },
  };
}

export async function upsert<T>(table: string, rows: Partial<T>[], onlyNew = false) {
  const out: { rows: T[]; inserted: number; skipped: number } = { rows: [], inserted: 0, skipped: 0 };
  // Keep request bodies small (Vercel body limit 4.5 MB).
  for (let i = 0; i < rows.length; i += 500) {
    const r = await call<{ rows: T[]; inserted: number; skipped: number }>({ action: "upsert", table, rows: rows.slice(i, i + 500), onlyNew });
    out.rows.push(...r.rows);
    out.inserted += r.inserted;
    out.skipped += r.skipped;
  }
  return out;
}

export async function update(table: string, ids: string[], patch: Record<string, unknown>) {
  if (!ids.length) return { updated: 0 };
  return call<{ updated: number }>({ action: "update", table, ids, patch });
}

export async function remove(table: string, ids: string[]) {
  return call<{ deleted: number }>({ action: "delete", table, ids });
}

export async function deleteDocument(id: string) {
  return call<{ transactions: number; invoices: number }>({ action: "deleteDocument", id });
}

const CHUNK = 2 * 1024 * 1024;
export async function uploadFile(path: string, file: Blob) {
  const uploadId = crypto.randomUUID();
  const total = Math.max(1, Math.ceil(file.size / CHUNK));
  if (total > 10) throw new Error("File is larger than 20 MB");
  for (let i = 0; i < total; i++) {
    const form = new FormData();
    form.append("path", path);
    form.append("uploadId", uploadId);
    form.append("index", String(i));
    form.append("total", String(total));
    form.append("chunk", file.slice(i * CHUNK, (i + 1) * CHUNK));
    const res = await fetch("/api/ledger/files", { method: "POST", body: form, credentials: "same-origin" });
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      throw new Error(j.error?.message || "Upload failed");
    }
  }
}

export async function downloadFile(path: string): Promise<Blob> {
  const r = await fetch("/api/ledger/files?path=" + encodeURIComponent(path), { cache: "no-store", credentials: "same-origin" });
  if (!r.ok) throw new Error("File download failed");
  return r.blob();
}

export async function vault(action: "status" | "list" | "save" | "clear", password?: string) {
  const r = await fetch("/api/vault", {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, password }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || "Password vault unavailable");
  return j as { enabled?: boolean; passwords?: string[]; ok?: boolean; error?: string };
}
