import { NextRequest, NextResponse } from "next/server";
import { OWNER_ID, authorized, deleteFiles, getFile, putFile, sameOrigin, validPath } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const CHUNK = 2 * 1024 * 1024;
const MAX_CHUNKS = 10; // 20 MB per document
const NO_STORE = { "Cache-Control": "private, no-store" };
const fail = (message: string, status = 400) =>
  NextResponse.json({ data: null, error: { message } }, { status, headers: NO_STORE });

const partPath = (id: string, i: number) => `${OWNER_ID}/_parts/${id}/${i}`;

export async function GET(req: NextRequest) {
  if (!authorized(req)) return fail("Not available on this address", 401);
  const path = req.nextUrl.searchParams.get("path");
  if (!validPath(path)) return fail("Invalid file path");
  try {
    const data = await getFile(path);
    if (!data) return fail("File not found", 404);
    const name = path.split("/").pop() || "document";
    return new Response(new Uint8Array(data), {
      headers: {
        ...NO_STORE,
        "Content-Type": "application/octet-stream",
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": `attachment; filename="${name.replace(/"/g, "")}"`,
      },
    });
  } catch {
    return fail("File download failed", 500);
  }
}

export async function POST(req: NextRequest) {
  if (!sameOrigin(req) || !authorized(req)) return fail("Not available on this address", 401);
  let id = "",
    total = 0;
  try {
    const f = await req.formData();
    const path = f.get("path");
    const uploadId = f.get("uploadId");
    const index = Number(f.get("index"));
    total = Number(f.get("total"));
    const chunk = f.get("chunk");
    if (
      !validPath(path) ||
      typeof uploadId !== "string" ||
      !/^[a-f0-9-]{36}$/.test(uploadId) ||
      !Number.isInteger(index) ||
      !Number.isInteger(total) ||
      total < 1 ||
      total > MAX_CHUNKS ||
      index < 0 ||
      index >= total ||
      !(chunk instanceof Blob) ||
      chunk.size > CHUNK
    )
      return fail("Invalid upload chunk");
    id = uploadId;

    if (total === 1) {
      await putFile(path, Buffer.from(await chunk.arrayBuffer()), true);
      return NextResponse.json({ data: { path }, error: null });
    }
    await putFile(partPath(id, index), Buffer.from(await chunk.arrayBuffer()), true);
    if (index === total - 1) {
      const parts: Buffer[] = [];
      for (let i = 0; i < total; i++) {
        const b = await getFile(partPath(id, i));
        if (!b) throw new Error("Incomplete upload");
        parts.push(b);
      }
      await putFile(path, Buffer.concat(parts), true);
      await deleteFiles(Array.from({ length: total }, (_, i) => partPath(id, i))).catch(() => undefined);
    }
    return NextResponse.json({ data: { path }, error: null });
  } catch (e) {
    console.error("upload", e);
    // Clean up orphaned chunks so failed uploads don't accumulate in storage.
    if (id && total > 1) await deleteFiles(Array.from({ length: total }, (_, i) => partPath(id, i))).catch(() => undefined);
    return fail("File save failed; please retry.", 500);
  }
}
