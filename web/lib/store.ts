// Server-only storage for the single-owner Lekha ledger.
//
// On Vercel: private Vercel Blob (JSON file per table + private document files).
// Locally (`npm run dev` without a Blob token): plain files under web/.data/.
//
// There is deliberately no login page. On Vercel, access is gated upstream by
// Vercel Deployment Protection (Vercel Authentication). The host allow-list
// below stops the API from answering on any other domain (preview URLs,
// unprotected aliases).
import { BlobPreconditionFailedError, del, get, put } from "@vercel/blob";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { NextRequest } from "next/server";

import { OWNER_ID } from "./owner";
export { OWNER_ID };
export type Row = Record<string, any>;

export const TABLES = [
  "transactions",
  "invoices",
  "documents",
  "journals",
  "settings",
  "commission_settlements",
  "document_periods",
  "accounts",
] as const;
export type Table = (typeof TABLES)[number];

const onVercel = () => process.env.VERCEL === "1";
export const mode = (): "blob" | "local" | "unconfigured" =>
  process.env.BLOB_READ_WRITE_TOKEN ? "blob" : onVercel() ? "unconfigured" : "local";

export function allowedHosts(): string[] {
  return (process.env.LEKHA_ALLOWED_HOSTS || "lekha-online.vercel.app")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
}

export function authorized(req: NextRequest): boolean {
  const host = req.nextUrl.hostname.toLowerCase();
  const m = mode();
  if (m === "unconfigured") return false;
  if (onVercel()) return allowedHosts().includes(host);
  // Local machine only: never answer on a LAN / public interface.
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
}

export function sameOrigin(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  return !!origin && origin === new URL(req.url).origin;
}

// ---------------------------------------------------------------- tables
const blobKey = (table: string) => `private-ledger/v1/${table}.json`;
const LOCAL_ROOT = path.join(process.cwd(), ".data");
const localTable = (table: string) => path.join(LOCAL_ROOT, "ledger", `${table}.json`);

async function readBlobTable(table: string): Promise<{ rows: Row[]; etag?: string }> {
  // Ask for the uncompressed body so the CDN keeps the strong ETag.
  const r = await get(blobKey(table), { access: "private", useCache: false, headers: { "accept-encoding": "identity" } });
  if (!r) return { rows: [] };
  if (r.statusCode !== 200 || !r.stream) throw new Error("Storage read unavailable");
  const rows = JSON.parse(await new Response(r.stream).text());
  if (!Array.isArray(rows)) throw new Error("Invalid ledger data");
  return { rows, etag: strongEtag(r.blob.etag) };
}

/**
 * get() can return a weak ETag (W/"...") when the Blob CDN compresses the
 * response, and a conditional write rejects it (vercel/storage#1121). The
 * quoted value is the same, so drop the W/ prefix. The write stays conditional.
 */
export function strongEtag(etag: string | undefined): string | undefined {
  if (!etag) return undefined;
  const e = etag.trim();
  return e.startsWith("W/") ? e.slice(2) : e;
}

const MAX_WRITE_ATTEMPTS = 8;
/** Exponential back-off with jitter: about 0.2, 0.4, 0.8 ... 3 s (about 10 s in all). */
const backoffMs = (attempt: number) => Math.min(3000, 200 * 2 ** attempt) + Math.random() * 150;

export async function readTable(table: Table): Promise<Row[]> {
  if (mode() === "blob") return (await readBlobTable(table)).rows;
  try {
    const rows = JSON.parse(await fs.readFile(localTable(table), "utf8"));
    return Array.isArray(rows) ? rows : [];
  } catch (e: any) {
    if (e?.code === "ENOENT") return [];
    throw e;
  }
}

let localQueue: Promise<unknown> = Promise.resolve();

/** Read-modify-write with optimistic concurrency (ETag) on Blob, a queue locally. */
export async function mutate<T = void>(table: Table, fn: (rows: Row[]) => { rows: Row[]; result?: T }): Promise<T | undefined> {
  if (mode() === "blob") {
    for (let attempt = 0; ; attempt++) {
      const { rows, etag } = await readBlobTable(table);
      const out = fn(rows);
      try {
        await put(blobKey(table), JSON.stringify(out.rows), {
          access: "private",
          addRandomSuffix: false,
          allowOverwrite: !!etag,
          ...(etag ? { ifMatch: etag } : {}),
          contentType: "application/json",
          cacheControlMaxAge: 60,
        });
        return out.result;
      } catch (e) {
        const conflict = e instanceof BlobPreconditionFailedError;
        console.warn("ledger write retry", {
          table,
          attempt: attempt + 1,
          etag: etag ?? null,
          conflict,
          error: (e as Error)?.message,
        });
        if (attempt + 1 >= MAX_WRITE_ATTEMPTS) throw e;
        await new Promise((r) => setTimeout(r, backoffMs(attempt)));
      }
    }
  }
  const run = async () => {
    const rows = await readTable(table);
    const out = fn(rows);
    const file = localTable(table);
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = file + "." + process.pid + ".tmp";
    await fs.writeFile(tmp, JSON.stringify(out.rows, null, 1));
    await fs.rename(tmp, file);
    return out.result;
  };
  const p = localQueue.then(run, run);
  localQueue = p.catch(() => undefined);
  return p;
}

// ---------------------------------------------------------------- files
const blobFile = (p: string) => "private-documents/" + p;
const localFile = (p: string) => path.join(LOCAL_ROOT, "files", ...p.split("/"));

export function validPath(p: unknown): p is string {
  return (
    typeof p === "string" &&
    p.startsWith(OWNER_ID + "/") &&
    p.length < 400 &&
    /^[a-zA-Z0-9_.\/-]+$/.test(p) &&
    !p.split("/").some((s) => s === ".." || s === "." || s === "")
  );
}

export async function putFile(p: string, data: Buffer | Blob, overwrite = false): Promise<void> {
  if (mode() === "blob") {
    await put(blobFile(p), data, { access: "private", addRandomSuffix: false, allowOverwrite: overwrite });
    return;
  }
  const f = localFile(p);
  await fs.mkdir(path.dirname(f), { recursive: true });
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(await data.arrayBuffer());
  await fs.writeFile(f, buf, { flag: overwrite ? "w" : "wx" });
}

export async function getFile(p: string): Promise<Buffer | null> {
  if (mode() === "blob") {
    const r = await get(blobFile(p), { access: "private", useCache: false });
    if (!r || r.statusCode !== 200 || !r.stream) return null;
    return Buffer.from(await new Response(r.stream).arrayBuffer());
  }
  try {
    return await fs.readFile(localFile(p));
  } catch {
    return null;
  }
}

export async function deleteFiles(paths: string[]): Promise<void> {
  if (!paths.length) return;
  if (mode() === "blob") {
    await del(paths.map(blobFile));
    return;
  }
  await Promise.all(paths.map((p) => fs.rm(localFile(p), { force: true })));
}
