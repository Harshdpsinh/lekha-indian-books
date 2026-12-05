// Encrypted store for PDF statement passwords (AES-256-GCM).
// Requires LEKHA_VAULT_KEY. Without it the vault is disabled (fails closed):
// passwords are then used only for the current upload and never saved.
import { NextRequest, NextResponse } from "next/server";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { OWNER_ID, authorized, mode, mutate, readTable, sameOrigin, type Row } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Stored in the generic "settings" table under a fixed id.
const VAULT_ID = "pdf-password-vault";

const reply = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

function keyFrom(material: string) {
  return createHash("sha256").update("lekha-pdf-vault-v1:").update(material).digest();
}
function currentKey(): Buffer | null {
  const k = process.env.LEKHA_VAULT_KEY || "";
  if (k.length < 16) return null;
  return keyFrom(k);
}
/** Old deployments derived the key from the Blob token; read those once and re-encrypt. */
function legacyKeys(): Buffer[] {
  const out: Buffer[] = [];
  if (process.env.BLOB_READ_WRITE_TOKEN) out.push(keyFrom(process.env.BLOB_READ_WRITE_TOKEN));
  return out;
}
function encrypt(plain: string, key: Buffer) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  return [iv, c.update(plain, "utf8"), c.final(), c.getAuthTag()].map((b) => b.toString("base64")).join(".");
}
function decrypt(token: string, key: Buffer): string | null {
  try {
    const [iv, a, b, tag] = token.split(".").map((x) => Buffer.from(x, "base64"));
    const d = createDecipheriv("aes-256-gcm", key, iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(Buffer.concat([a, b])), d.final()]).toString("utf8");
  } catch {
    return null;
  }
}

async function legacyRows(): Promise<Row[]> {
  // Previous versions used a separate "pdf_password_vault" table blob.
  try {
    const { get } = await import("@vercel/blob");
    if (mode() !== "blob") return [];
    const r = await get("private-ledger/v1/pdf_password_vault.json", { access: "private", useCache: false });
    if (!r || r.statusCode !== 200 || !r.stream) return [];
    const rows = JSON.parse(await new Response(r.stream).text());
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

export async function POST(req: NextRequest) {
  if (!sameOrigin(req) || !authorized(req)) return reply({ error: "Unauthorized" }, 403);
  const key = currentKey();
  let q: any;
  try {
    q = await req.json();
  } catch {
    return reply({ error: "Invalid JSON" }, 400);
  }
  if (q.action === "status") return reply({ enabled: !!key });
  if (!key) return reply({ enabled: false, passwords: [], error: "Password saving is off: set LEKHA_VAULT_KEY in Vercel environment variables." }, q.action === "list" ? 200 : 400);

  try {
    if (q.action === "list") {
      const settings = await readTable("settings");
      const entry = settings.find((r) => r.id === VAULT_ID);
      const tokens: string[] = entry?.encrypted ?? [];
      const passwords = tokens.map((t) => decrypt(t, key)).filter((x): x is string => x !== null);
      // One-time migration from the legacy table / legacy key.
      const legacy = await legacyRows();
      const migrated: string[] = [];
      for (const row of legacy) {
        for (const k of legacyKeys()) {
          const p = decrypt(String(row.encrypted || ""), k);
          if (p && !passwords.includes(p) && !migrated.includes(p)) migrated.push(p);
        }
      }
      if (migrated.length) {
        const all = [...passwords, ...migrated].slice(0, 50);
        await mutate("settings", (rows) => ({
          rows: [...rows.filter((r) => r.id !== VAULT_ID), { id: VAULT_ID, user_id: OWNER_ID, encrypted: all.map((p) => encrypt(p, key)) }],
        }));
        return reply({ enabled: true, passwords: all });
      }
      return reply({ enabled: true, passwords });
    }
    if (q.action === "save") {
      if (typeof q.password !== "string" || !q.password.length || q.password.length > 256) return reply({ error: "Invalid password" }, 400);
      await mutate("settings", (rows) => {
        const entry = rows.find((r) => r.id === VAULT_ID);
        const tokens: string[] = entry?.encrypted ?? [];
        const plain = tokens.map((t) => decrypt(t, key)).filter((x): x is string => x !== null);
        if (plain.includes(q.password)) return { rows };
        if (plain.length >= 50) throw new Error("Vault limit reached");
        const next = { id: VAULT_ID, user_id: OWNER_ID, encrypted: [...tokens, encrypt(q.password, key)] };
        return { rows: [...rows.filter((r) => r.id !== VAULT_ID), next] };
      });
      return reply({ ok: true });
    }
    if (q.action === "clear") {
      await mutate("settings", (rows) => ({ rows: rows.filter((r) => r.id !== VAULT_ID) }));
      return reply({ ok: true });
    }
    return reply({ error: "Unknown operation" }, 400);
  } catch {
    return reply({ error: "Password vault unavailable; please retry." }, 500);
  }
}
