import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// Local file storage in a temporary folder (no Blob token, not on Vercel).
process.chdir(mkdtempSync(path.join(tmpdir(), "lekha-ledger-")));
delete process.env.BLOB_READ_WRITE_TOKEN;
delete process.env.VERCEL;

test("deleting a document removes it and the entries read from it", async () => {
  const { NextRequest } = await import("next/server");
  const { POST } = await import("../app/api/ledger/route");
  const call = async (body: unknown) => {
    const res = await POST(new NextRequest("http://localhost/api/ledger", { method: "POST", headers: { origin: "http://localhost", "content-type": "application/json" }, body: JSON.stringify(body) }));
    return { status: res.status, json: await res.json() };
  };
  assert.equal((await call({ action: "upsert", table: "documents", rows: [{ id: "doc1", name: "a.pdf", file_hash: "h1" }] })).status, 200);
  await call({ action: "upsert", table: "transactions", rows: [{ fingerprint: "f1", source_document_id: "doc1", amount_paise: 100 }, { fingerprint: "f2", source_document_id: "other", amount_paise: 200 }] });
  await call({ action: "upsert", table: "invoices", rows: [{ kind: "sale", invoice_no: "X/1", party: "P", source_document_id: "doc1" }] });

  const del = await call({ action: "deleteDocument", id: "doc1" });
  assert.equal(del.status, 200, JSON.stringify(del.json));
  assert.deepEqual(del.json.data, { transactions: 1, invoices: 1 });

  const loaded = (await call({ action: "load" })).json.data;
  assert.equal(loaded.documents.length, 0);
  assert.deepEqual(loaded.transactions.map((t: { fingerprint: string }) => t.fingerprint), ["f2"]);
  assert.equal(loaded.invoices.length, 0);
  assert.equal((await call({ action: "deleteDocument", id: "" })).status, 400);
  assert.equal((await call({ action: "upsert", table: "nope", rows: [{}] })).json.error.message, "Unknown table");
});
