// Statement parsers that read PDF text by position (PDF.js x/y), for the bank and
// card layouts seen in Indian statements. Every figure is cross-checked: bank rows
// against the running balance, card rows against the printed summary (in ingest).
import type { ImportRow } from "./processing";

export type Cell = { x: number; s: string };
export type PositionedLine = { y: number; cells: Cell[]; page?: number };
export type LayoutResult = { rows: ImportRow[]; issues: string[]; format: string; opening_paise: number | null; closing_paise: number | null };

const MON: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

function isoDate(d: number, m: number, y: number): string | null {
  if (y < 100) y += 2000;
  const iso = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const t = new Date(iso + "T00:00:00Z");
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === iso ? iso : null;
}

const NUM_DATE = /^(\d{1,2})[.\/-](\d{1,2})[.\/-](\d{4}|\d{2})\b/;
const MON_DATE = /^(\d{1,2})[ \/-]([A-Za-z]{3,9})[ \/,-]+(\d{4}|\d{2})\b/;

/** A date at the start of a cell ("15/11/2026| 09:29", "23 Nov 26", "19-11-2026 OTHER ATMS"). */
export function leadingDate(s: string): { date: string; rest: string } | null {
  const t = s.trim();
  let m = t.match(NUM_DATE);
  if (m) {
    const date = isoDate(Number(m[1]), Number(m[2]), Number(m[3]));
    return date ? { date, rest: t.slice(m[0].length) } : null;
  }
  m = t.match(MON_DATE);
  if (m) {
    const mo = MON[m[2].slice(0, 3).toLowerCase()];
    const date = mo ? isoDate(Number(m[1]), mo, Number(m[3])) : null;
    return date ? { date, rest: t.slice(m[0].length) } : null;
  }
  return null;
}

/** The cell is only a date, optionally with a time ("15/11/2026| 09:29"). */
function cellDate(s: string): string | null {
  const d = leadingDate(s);
  if (!d) return null;
  const rest = d.rest.replace(/^\s*\|?\s*(\d{1,2}:\d{2}(:\d{2})?)?\s*$/, "");
  return rest ? null : d.date;
}

const MONEY_CELL = /^(?:[₹`r]\s*)?(-?(?:\d{1,3}(?:,\d{2,3})+|\d+)\.\d{2})(?:\s*(CR|Cr|cr|DR|Dr|dr|C|D))?$/;
export function money(s: string): { paise: number; suffix: string } | null {
  const m = s.trim().match(MONEY_CELL);
  if (!m) return null;
  const v = Math.round(Number(m[1].replace(/,/g, "")) * 100);
  return Number.isSafeInteger(v) ? { paise: v, suffix: (m[2] || "").toUpperCase() } : null;
}

const SUFFIX = /^(CR|Cr|C|DR|Dr|D)$/;
const CARD_CREDIT = /PAYMENT RECEIVED|PAYMENT RECD|THANK YOU|REFUND|REVERSAL|\bREV\b|CASHBACK|CREDIT ADJ|AUTOPAY|BBPS PAYMENT/i;
const day = (iso: string) => Date.parse(iso + "T00:00:00Z") / 86400000;

type Row = ImportRow & { page: number; y: number; descFrom: number; descTo: number };

/** Adds wrapped narration lines (no date, no amount) to the nearest row on the same page. */
function attachWrapped(lines: PositionedLine[], rows: Row[], skip: Set<PositionedLine>, maxGap: number) {
  for (const l of lines) {
    if (skip.has(l)) continue;
    const page = l.page ?? 1;
    let best: Row | null = null;
    for (const r of rows) if (r.page === page && Math.abs(r.y - l.y) <= maxGap && (!best || Math.abs(r.y - l.y) < Math.abs(best.y - l.y))) best = r;
    if (!best) continue;
    const words = l.cells.filter((c) => c.x >= best!.descFrom - 4 && c.x < best!.descTo && !money(c.s)).map((c) => c.s);
    if (!words.length) continue;
    best.description = (l.y > best.y ? words.join(" ") + " " + best.description : best.description + " " + words.join(" ")).replace(/\s+/g, " ").trim();
  }
}

function dropOutliers(rows: Row[], issues: string[]) {
  if (rows.length < 3) return rows;
  const sorted = rows.map((r) => day(r.txn_date)).sort((a, b) => a - b);
  const mid = sorted[Math.floor(sorted.length / 2)];
  const kept = rows.filter((r) => Math.abs(day(r.txn_date) - mid) <= 150);
  if (kept.length < rows.length) issues.push(`${rows.length - kept.length} example or out-of-period rows were ignored.`);
  return kept;
}

const strip = (r: Row): ImportRow => ({ txn_date: r.txn_date, description: r.description.slice(0, 300), amount_paise: r.amount_paise, direction: r.direction, reference: null, balance_paise: r.balance_paise ?? null });

/** Card statements: a table with a Date and an Amount heading, one amount per dated row. */
export function parseCardPositioned(lines: PositionedLine[]): LayoutResult {
  const rows: Row[] = [];
  const issues: string[] = [];
  const used = new Set<PositionedLine>();
  let amountX: number | null = null;
  let zero = 0;
  for (const line of lines) {
    const cells = [...line.cells].sort((a, b) => a.x - b.x);
    const amountHead = cells.find((c) => /^amount\b/i.test(c.s));
    if (amountHead && cells.some((c) => /^(date|transaction|txn)\b/i.test(c.s))) {
      amountX = amountHead.x;
      used.add(line);
      continue;
    }
    if (amountX === null) continue;
    const di = cells.findIndex((c) => cellDate(c.s));
    if (di < 0) continue;
    const dateCell = cells[di];
    const after = cells.slice(di + 1);
    const amounts = after.map((c, i) => ({ c, i, m: money(c.s) })).filter((a) => a.m);
    if (!amounts.length) continue;
    const pick = amounts.reduce((a, b) => (Math.abs(b.c.x - amountX!) < Math.abs(a.c.x - amountX!) ? b : a));
    if (Math.abs(pick.c.x - amountX) > 90) continue;
    used.add(line);
    const amount = pick.m!.paise;
    if (amount <= 0) {
      zero++;
      continue;
    }
    const next = after[pick.i + 1];
    const suffix = pick.m!.suffix || (next && next.x - pick.c.x < 60 && SUFFIX.test(next.s) ? next.s.toUpperCase() : "");
    const plus = after.some((c) => c.s === "+" && c.x < pick.c.x && pick.c.x - c.x <= 20);
    const desc = after
      .slice(0, pick.i)
      .filter((c) => !money(c.s) && !/^(\+|[+-]?\s*\d+|C|D|l|r|`|₹|EMI|Convert)$/i.test(c.s))
      .map((c) => c.s)
      .join(" ");
    const credit = suffix === "CR" || suffix === "C" ? true : suffix === "DR" || suffix === "D" ? false : plus || CARD_CREDIT.test(desc);
    rows.push({
      txn_date: cellDate(dateCell.s)!,
      description: desc,
      amount_paise: amount,
      direction: credit ? "credit" : "debit",
      reference: null,
      page: line.page ?? 1,
      y: line.y,
      descFrom: dateCell.x + 20,
      descTo: amountX - 40,
    });
  }
  attachWrapped(lines, rows, used, 9);
  for (const r of rows) if (!r.description) r.description = r.direction === "credit" ? "Card credit" : "Card purchase";
  if (zero) issues.push(`${zero} zero-value rows were not imported.`);
  const kept = dropOutliers(rows, issues);
  const s = cardSummary(lines);
  return { rows: kept.map(strip), issues, format: kept.length ? "card-positioned" : "unrecognized", opening_paise: s.opening, closing_paise: s.closing };
}

/** Bank statements: dated rows with a running balance; amount and direction come from the balance change. */
export function parseBankPositioned(lines: PositionedLine[]): LayoutResult {
  const rows: Row[] = [];
  const issues: string[] = [];
  const used = new Set<PositionedLine>();
  let header: { debit: number | null; credit: number | null; balance: number } | null = null;
  let prev: number | null = null;
  let opening: number | null = null;
  let mismatched = 0;
  for (const line of lines) {
    const cells = [...line.cells].sort((a, b) => a.x - b.x);
    const bal = cells.find((c) => /^balance$/i.test(c.s));
    if (bal && cells.some((c) => /^date$/i.test(c.s))) {
      header = {
        debit: cells.find((c) => /^(withdrawals?|debits?)\b/i.test(c.s))?.x ?? null,
        credit: cells.find((c) => /^(deposits?|credits?)\b/i.test(c.s))?.x ?? null,
        balance: bal.x,
      };
      used.add(line);
      continue;
    }
    if (!header) continue;
    const text = cells.map((c) => c.s).join(" ");
    const amounts = cells.map((c) => money(c.s)).filter((m): m is { paise: number; suffix: string } => !!m);
    if (/opening balance|brought forward|\bb\/f\b/i.test(text) && amounts.length === 1) {
      // "Your Opening Balance on 01-11-26: 216369.90" or a dated "B/F" row.
      prev = opening = amounts[amounts.length - 1].paise;
      used.add(line);
      continue;
    }
    const first = cells[0];
    const lead = first && first.x < 80 ? leadingDate(first.s) : null;
    if (!lead) continue;
    const moneyCells = cells.filter((c) => c.x > first.x && money(c.s));
    if (moneyCells.length < 2 && !(moneyCells.length === 1 && prev !== null)) continue;
    used.add(line);
    const balanceCell = moneyCells[moneyCells.length - 1];
    const balance = money(balanceCell.s)!.paise;
    const others = moneyCells.slice(0, -1).map((c) => ({ x: c.x, v: money(c.s)!.paise })).filter((o) => o.v > 0);
    const descTo = Math.min(header.debit ?? Infinity, header.credit ?? Infinity, balanceCell.x) - 10;
    const desc = [lead.rest.trim(), ...cells.filter((c) => c !== first && c.x < descTo && !money(c.s) && c.s !== "-").map((c) => c.s)].filter(Boolean).join(" ");
    if (/^(b\/f|opening balance)/i.test(desc)) {
      prev = opening = balance;
      continue;
    }
    let amount: number, credit: boolean;
    if (prev !== null) {
      const delta = balance - prev;
      amount = Math.abs(delta);
      credit = delta > 0;
      if (!amount || !others.some((o) => o.v === amount)) mismatched++;
    } else if (others.length === 1 && header.debit !== null && header.credit !== null) {
      amount = others[0].v;
      credit = Math.abs(others[0].x - header.credit) < Math.abs(others[0].x - header.debit);
      opening = balance + (credit ? -amount : amount);
    } else {
      mismatched++;
      prev = balance;
      continue;
    }
    prev = balance;
    if (!amount) continue;
    rows.push({ txn_date: lead.date, description: desc, amount_paise: amount, direction: credit ? "credit" : "debit", reference: null, balance_paise: balance, page: line.page ?? 1, y: line.y, descFrom: first.x + 20, descTo });
  }
  attachWrapped(lines, rows, used, 9);
  if (mismatched) issues.push(`${mismatched} rows did not match the running balance. Some rows may be missing or misread.`);
  return { rows: rows.map(strip), issues, format: rows.length ? "bank-balance-positioned" : "unrecognized", opening_paise: opening, closing_paise: rows.length ? rows[rows.length - 1].balance_paise ?? null : null };
}

/** Value for a summary label: to its right on the same line, else the nearest figure below it. */
function labelValue(lines: PositionedLine[], label: RegExp): { paise: number; suffix: string } | null {
  for (let i = 0; i < lines.length; i++) {
    const cells = [...lines[i].cells].sort((a, b) => a.x - b.x);
    for (let k = 0; k < cells.length; k++) {
      if (!label.test(cells[k].s)) continue;
      const withSuffix = (list: Cell[], j: number) => {
        const m = money(list[j].s)!;
        const n = list[j + 1];
        return { paise: m.paise, suffix: m.suffix || (n && n.x - list[j].x < 60 && SUFFIX.test(n.s) ? n.s.toUpperCase() : "") };
      };
      for (let j = k + 1; j < cells.length && j <= k + 3; j++) if (money(cells[j].s)) return withSuffix(cells, j);
      const x = cells[k].x;
      for (let j = i + 1; j < lines.length && (lines[j].page ?? 1) === (lines[i].page ?? 1) && lines[i].y - lines[j].y <= 50; j++) {
        const below = [...lines[j].cells].sort((a, b) => a.x - b.x);
        let best = -1;
        below.forEach((c, n) => {
          if (money(c.s) && Math.abs(c.x - x) <= 70 && (best < 0 || Math.abs(c.x - x) < Math.abs(below[best].x - x))) best = n;
        });
        if (best >= 0) return withSuffix(below, best);
      }
    }
  }
  return null;
}

/** Card opening (previous balance) and closing (amount owed), as amounts owed: a credit balance is negative. */
export function cardSummary(lines: PositionedLine[]): { opening: number | null; closing: number | null } {
  const signed = (v: { paise: number; suffix: string } | null) => (v ? (v.suffix === "CR" || v.suffix === "C" ? -v.paise : v.paise) : null);
  const first = (res: RegExp[]) => {
    for (const re of res) {
      const v = labelValue(lines, re);
      if (v) return signed(v);
    }
    return null;
  };
  return {
    opening: first([/previous (statement )?(balance|dues)/i, /last bill amount/i, /opening balance/i]),
    closing: first([/total outstanding/i, /total (amount|payment) due/i, /closing balance/i]),
  };
}
