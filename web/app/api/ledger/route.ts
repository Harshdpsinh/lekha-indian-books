import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import {
  OWNER_ID,
  TABLES,
  authorized,
  deleteFiles,
  mode,
  mutate,
  readTable,
  sameOrigin,
  type Row,
  type Table,
} from "@/lib/store";
import { sameInvoice } from "@/lib/auto-invoice";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };
const ok = (data: unknown) => NextResponse.json({ data, error: null }, { headers: NO_STORE });
const fail = (message: string, status = 400) =>
  NextResponse.json({ data: null, error: { message } }, { status, headers: NO_STORE });

/** Natural keys used for de-duplication on upsert. Every table also has `id`. */
const NATURAL_KEY: Partial<Record<Table, string[]>> = {
  transactions: ["fingerprint"],
  invoices: ["kind", "invoice_no", "party"],
  documents: ["file_hash"],
};

const LOAD_TABLES: Table[] = ["transactions", "invoices", "documents", "journals", "settings"];

function sameKey(a: Row, b: Row, keys: string[]) {
  return keys.every((k) => a[k] !== undefined && a[k] !== null && a[k] !== "" && String(a[k]).toLowerCase() === String(b[k]).toLowerCase());
}

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return fail("Invalid origin", 403);
  let q: any;
  try {
    q = await req.json();
  } catch {
    return fail("Invalid JSON");
  }

  if (q.action === "session") {
    return ok({ mode: mode(), authorized: authorized(req) });
  }
  if (!authorized(req)) {
    return fail(
      mode() === "unconfigured"
        ? "Storage is not configured. Add Vercel Blob storage to this project."
        : "This site only answers on its protected address.",
      401,
    );
  }

  try {
    if (q.action === "load") {
      const entries = await Promise.all(LOAD_TABLES.map(async (t) => [t, (await readTable(t)).filter((r) => r.user_id === OWNER_ID && r.id !== "pdf-password-vault")] as const));
      return ok(Object.fromEntries(entries));
    }

    if (q.action === "deleteDocument") {
      const id = String(q.id || "");
      if (!id || id.length > 100) return fail("Document id needed");
      const docs = await readTable("documents");
      const doc = docs.find((d) => d.id === id && d.user_id === OWNER_ID);
      if (!doc) return fail("Document not found", 404);
      const removeFrom = async (t: Table) =>
        mutate(t, (rows) => {
          const out = rows.filter((r) => !(r.user_id === OWNER_ID && r.source_document_id === id));
          return { rows: out, result: rows.length - out.length };
        });
      const [txns, invoices] = [await removeFrom("transactions"), await removeFrom("invoices")];
      await mutate("documents", (rows) => ({ rows: rows.filter((r) => r.id !== id) }));
      if (doc.storage_path) await deleteFiles([doc.storage_path]).catch(() => undefined);
      return ok({ transactions: txns, invoices });
    }

    const table = q.table as Table;
    if (!TABLES.includes(table)) return fail("Unknown table");

    if (q.action === "upsert") {
      const incoming: Row[] = (Array.isArray(q.rows) ? q.rows : [q.rows]).filter((r: unknown) => r && typeof r === "object");
      if (!incoming.length) return ok({ rows: [], inserted: 0, skipped: 0 });
      const onlyNew = q.onlyNew === true;
      const result = await mutate(table, (rows) => {
        const out = [...rows];
        const stored: Row[] = [];
        let inserted = 0,
          skipped = 0;
        for (const raw of incoming) {
          const { user_id: _u, ...data } = raw;
          const keys = NATURAL_KEY[table];
          let i = data.id ? out.findIndex((x) => x.id === data.id) : -1;
          if (i < 0 && table === "invoices") i = out.findIndex((x) => x.user_id === OWNER_ID && sameInvoice(x, data));
          else if (i < 0 && keys) i = out.findIndex((x) => x.user_id === OWNER_ID && sameKey(x, data, keys));
          if (i >= 0) {
            if (onlyNew) {
              skipped++;
              stored.push(out[i]); // return the stored id, never a new one
              continue;
            }
            out[i] = { ...out[i], ...data, id: out[i].id, user_id: OWNER_ID, created_at: out[i].created_at };
            stored.push(out[i]);
          } else {
            const row = { ...data, id: data.id || randomUUID(), user_id: OWNER_ID, created_at: data.created_at || new Date().toISOString() };
            out.push(row);
            stored.push(row);
            inserted++;
          }
        }
        return { rows: out, result: { rows: stored, inserted, skipped } };
      });
      return ok(result);
    }

    if (q.action === "update") {
      const ids: string[] = Array.isArray(q.ids) ? q.ids.map(String) : [];
      if (!ids.length || !q.patch || typeof q.patch !== "object") return fail("Update needs ids and patch");
      const { id: _i, user_id: _u, created_at: _c, ...patch } = q.patch;
      const set = new Set(ids);
      const count = await mutate(table, (rows) => {
        let n = 0;
        const out = rows.map((r) => (r.user_id === OWNER_ID && set.has(r.id) ? (n++, { ...r, ...patch, updated_at: new Date().toISOString() }) : r));
        return { rows: out, result: n };
      });
      return ok({ updated: count });
    }

    if (q.action === "delete") {
      if (table === "journals") return fail("Posted journals cannot be deleted; post a reversal instead.");
      const ids = new Set<string>(Array.isArray(q.ids) ? q.ids.map(String) : []);
      const count = await mutate(table, (rows) => {
        const out = rows.filter((r) => !(r.user_id === OWNER_ID && ids.has(r.id)));
        return { rows: out, result: rows.length - out.length };
      });
      return ok({ deleted: count });
    }

    return fail("Unknown operation");
  } catch (e) {
    console.error("ledger", q?.action, e);
    return fail("Ledger operation failed; please retry.", 500);
  }
}
