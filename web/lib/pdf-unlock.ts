// Opens a PDF in the browser, trying saved passwords first. Passwords never leave
// the browser except when the owner chooses to save one in the encrypted vault.
export async function unlockPdf(file: File, passwords: string[], maxPages = 3) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  if (typeof window !== "undefined") pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
  const candidates = [...new Set(["", ...passwords.filter(Boolean)])];
  const bytes = new Uint8Array(await file.arrayBuffer());
  for (const password of candidates) {
    const task = pdfjs.getDocument({ data: bytes.slice(), password: password || undefined, isEvalSupported: false });
    try {
      const doc = await task.promise;
      try {
        const texts: string[] = [];
        for (let p = 1; p <= Math.min(doc.numPages, maxPages); p++) {
          const page = await doc.getPage(p);
          const t = await page.getTextContent();
          // Group text by line (y position) so labels and values stay together.
          const rows = new Map<number, { x: number; s: string }[]>();
          for (const i of t.items) {
            if (!("str" in i) || !i.str.trim()) continue;
            const y = Math.round(i.transform[5] / 3) * 3;
            const arr = rows.get(y) ?? [];
            arr.push({ x: i.transform[4], s: i.str.trim() });
            rows.set(y, arr);
          }
          for (const [, cells] of [...rows].sort((a, b) => b[0] - a[0])) texts.push(cells.sort((a, b) => a.x - b.x).map((c) => c.s).join(" "));
        }
        return { password, encrypted: !!password, pages: doc.numPages, text: texts.join("\n") };
      } finally {
        await doc.destroy();
      }
    } catch (e) {
      await task.destroy().catch(() => {});
      if (!(e instanceof Error) || !(e.name === "PasswordException" || /password/i.test(e.message))) throw e;
    }
  }
  throw Error("PASSWORD_REQUIRED: none of the saved or entered passwords opened this PDF.");
}
