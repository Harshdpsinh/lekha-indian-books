"""SQLite accumulation. Fingerprint unique — re-uploads never duplicate rows."""
from __future__ import annotations
import sqlite3
from pathlib import Path

DB = Path.home() / ".lekha" / "books.sqlite"

DDL = """
CREATE TABLE IF NOT EXISTS txns (
  fingerprint TEXT PRIMARY KEY,
  date TEXT, description TEXT, amount REAL, direction TEXT,
  category TEXT, register TEXT, gstin TEXT, source TEXT,
  tds REAL, confidence REAL
);
CREATE TABLE IF NOT EXISTS rules (pattern TEXT PRIMARY KEY, category TEXT, hits INTEGER);
CREATE TABLE IF NOT EXISTS documents (filename TEXT PRIMARY KEY, parser TEXT, rows INTEGER, ingested_at TEXT);
"""

def connect() -> sqlite3.Connection:
    DB.parent.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(DB)
    con.row_factory = sqlite3.Row
    con.executescript(DDL)
    return con

def fingerprint(r: dict, occurrence: int = 0) -> str:
    """Row identity. `occurrence` numbers identical rows inside one file (0, 1, 2...)
    so two genuine same-day ₹250 payments are both kept, while re-uploading the
    same statement still skips every row."""
    desc = " ".join((r.get("description") or "").lower().split())[:120]
    amt = float(r.get("amount") or 0)
    extra = "|".join(str(r.get(k) or "") for k in ("source", "invoice_no", "gstin"))
    base = f"{r.get('date')}|{r.get('direction')}|{amt:.2f}|{desc}|{extra}"
    return base if not occurrence else f"{base}#{occurrence}"

def fingerprints(rows: list[dict]) -> list[str]:
    seen: dict[str, int] = {}
    out = []
    for r in rows:
        base = fingerprint(r)
        n = seen.get(base, 0)
        seen[base] = n + 1
        out.append(fingerprint(r, n))
    return out

def upsert_rows(rows: list[dict]) -> tuple[int, int]:
    con = connect()
    added = skipped = 0
    for r, fp in zip(rows, fingerprints(rows)):
        try:
            con.execute(
                "INSERT INTO txns VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                (fp, r.get("date"), r.get("description"), r.get("amount"), r.get("direction"),
                 r.get("category"), r.get("register"), r.get("gstin"), r.get("source"),
                 r.get("tds"), r.get("confidence")),
            )
            added += 1
        except sqlite3.IntegrityError:
            skipped += 1
    con.commit()
    con.close()
    return added, skipped

def fy_bounds(fy: str) -> tuple[str, str]:
    """'2026-27' -> ('2026-04-01', '2027-03-31')."""
    start = int(fy[:4])
    return f"{start}-04-01", f"{start + 1}-03-31"

def load_rows(fy: str = "all", month: str = "all", start: str = "", end: str = "") -> list[dict]:
    """Filter in SQL. Rows without a date are kept (shown first) so nothing silently disappears."""
    where, params = [], []
    if fy != "all":
        a, b = fy_bounds(fy)
        where.append("(date IS NULL OR date='' OR (date>=? AND date<=?))"); params += [a, b]
    if month and month != "all":
        where.append("(date IS NULL OR date='' OR date LIKE ?)"); params.append(month + "%")
    if start:
        where.append("(date IS NULL OR date='' OR date>=?)"); params.append(start)
    if end:
        where.append("(date IS NULL OR date='' OR date<=?)"); params.append(end)
    sql = "SELECT * FROM txns" + (" WHERE " + " AND ".join(where) if where else "") + " ORDER BY date"
    con = connect()
    try:
        return [dict(r) for r in con.execute(sql, params)]
    finally:
        con.close()

def load_rules() -> list[dict]:
    con = connect()
    rows = [dict(r) for r in con.execute("SELECT * FROM rules")]
    con.close()
    return rows

def save_rule(pattern: str, category: str) -> None:
    con = connect()
    con.execute(
        "INSERT INTO rules(pattern, category, hits) VALUES (?,?,1) ON CONFLICT(pattern) DO UPDATE SET category=excluded.category, hits=hits+1",
        (pattern, category),
    )
    con.commit()
    con.close()

def recategorise(fp: str, category: str) -> None:
    con = connect()
    con.execute("UPDATE txns SET category=? WHERE fingerprint=?", (category, fp))
    con.commit()
    con.close()
