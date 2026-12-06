# Lekha — Repository Review

## 1. What this repo is

**Lekha** is a local-first bookkeeping tool for an Indian individual/small business. It reads bank, card, UPI, GST invoice, utility and investment statements (PDF/CSV/XLSX), stores them in SQLite, categorises them, and produces CA-ready exports and **draft** GST working papers. It is not a filing tool.

There are **two separate apps** in the repo that do not share data:

| Part | Stack | Storage | Entry point |
|---|---|---|---|
| Desktop app | Python 3.10+, Streamlit, pandas, pypdf, cryptography | `~/.lekha/books.sqlite` | `START-HERE.bat` / `run_app.sh` → `app/streamlit_app.py` |
| Web preview | Next.js 15, React 19, pdfjs, ExcelJS | Vercel Blob (JSON files per table) | `web/app/page.tsx` |

### Layout

```
lekha/                      Python core
  pdf.py                    PDF/XLSX/CSV → text (password retry list)
  extract/                  Regex parsers: bank, cards, upi, gst, utilities + classify()
  spend.py                  Keyword categoriser + learned rules
  db.py                     Legacy `txns` table, fingerprint de-dup, FY/month filtering
  accounting.py             Double-entry engine: books, accounts, journals (integer paise),
                            reversals, closed periods, statement staging, GSTR-2B matching
  reconciliation.py         Statement-line ↔ journal allocation, balance check
  gst_reports.py            Draft GST work-paper ZIP (explicitly "NOT FOR FILING")
  excel.py, gaps.py, memory.py, vault.py, config.py
app/
  streamlit_app.py          Upload lanes, ledger, review queue, export
  pages/1_Accounting_Workbench.py
  pages/2_Reconciliation_and_GST.py
web/                        Next.js single-user online preview
  app/api/ledger            JSON-table CRUD on Vercel Blob
  app/api/ledger/files      Chunked private file upload/download
  app/api/pdf-vault         AES-GCM PDF-password store
  lib/                      Statement/PDF/invoice parsers, yearly reports
  supabase/*.sql            Supabase schema + RLS (currently unused by code)
tests/                      unittest: accounting + bank/GST reports (16 tests, all pass)
.github/workflows/          CI: compile + test_accounting.py only
```

### Two data models
1. **Legacy (`txns`)** — rows from the upload lanes; float amounts; text fingerprint as PK.
2. **Accounting engine** — separate tables, integer paise, balanced journals, audit log. Fed only by manual entry and structured CSV staging. **Nothing connects legacy `txns` to the journals.**

---

## 2. Bugs

Severity: 🔴 data loss / wrong numbers / security · 🟠 incorrect behaviour · 🟡 minor

### 🔴 Confirmed by running the code

| # | Where | Bug | Repro / effect |
|---|---|---|---|
| B1 | `lekha/extract/gst.py` + `lekha/db.py:fingerprint` | GST/utility invoice rows have no `date`, `amount`, `direction`, `description` → every invoice gets fingerprint `None\|None\|0.00\|`. | Upload two different invoices: first is added, second reported as "duplicate skipped". **All invoices after the first are silently dropped.** |
| B2 | `lekha/db.py:fingerprint` | Fingerprint = date+direction+amount+first 48 chars of description. Two genuine identical same-day transactions (two ₹250 Swiggy orders) collapse into one. | Verified: 3 lines in → 2 added, 1 skipped. Totals are understated. Statement running balance or row index should be part of the key. |
| B3 | `lekha/db.py:load_rows` | Rows with `date=None` get FY `"-1-0"` and are excluded from every FY filter (default sidebar FY is `2026-27`). | Invoices never appear in the dashboard/ledger unless FY = `all`. |

### 🔴 Security

| # | Where | Bug |
|---|---|---|
| S1 | `app/streamlit_app.py` | PDF passwords stored **plaintext** in `~/.lekha/pdf_tries.txt`, and the "extra" password typed per upload is appended there automatically. The app warns, but the encrypted `vault.py` already exists and is not used for this. |
| S2 | `app/streamlit_app.py` vault unlock | Any exception (including **wrong passphrase**) is treated as "New vault". Nothing ever calls `vault.save`, so the vault is effectively dead code; if a save were wired in, a typo would overwrite the real vault. |
| S3 | `lekha/vault.py:save` | Writes `salt` then `vault.bin` non-atomically. Crash between the two writes = vault permanently undecryptable. |
| S4 | `web/app/api/pdf-vault/route.ts:key()` | Key = SHA-256 of `LEKHA_VAULT_KEY` **or `BLOB_READ_WRITE_TOKEN` or `""`**. With neither set, all passwords are encrypted with a public constant key. Using the Blob token as key material also means anyone with storage access can decrypt. `list` returns every password in plaintext to the browser. |
| S5 | `web/lib/ledger-server.ts:authorized` | The only authorization is `hostname === "lekha-online.vercel.app"`. Security relies 100% on Vercel Deployment Protection being on. If it is ever disabled (or a bypass link is created), all financial data and passwords are public. No session/user check in code. |
| S6 | `web/lib/auto-invoice.ts`, `ledger-server.ts` | Personal business name (`gohil insurance/investments`) and production hostname hardcoded in a public repo. |

### 🟠 Logic / accounting

| # | Where | Bug |
|---|---|---|
| L1 | `lekha/accounting.py` (all `with _connect(...) as con`) | `sqlite3.Connection` as a context manager **commits but never closes**. Every call leaks a connection; on Windows this keeps the DB file locked. Use `contextlib.closing` or explicit `close()`. Same in `reconciliation.py` and both Streamlit pages. |
| L2 | `accounting.py:_connect` | Runs the full `CREATE TABLE` script on every call (and `reconciliation._db` runs a second one). Slow and noisy; run migrations once. |
| L3 | `accounting.py:reverse_journal` | No guard against reversing the same journal twice, or reversing a reversal. |
| L4 | `accounting.py:post_journal` | `Decimal(str(None))` raises `InvalidOperation`, not `ValueError`; negative amounts are silently treated as 0. UI allows the same account on both debit and credit side. |
| L5 | `accounting.py:reconcile_gstr2b` | Results keyed by dict → two invoices that normalise to the same key (`INV/1` vs `INV1`) silently overwrite each other. `-` and `.` are not normalised, so `INV-1` ≠ `INV1`. |
| L6 | `gst_reports.py:draft_gst_workpapers` | `reconcile_gstr2b` is not period-scoped, so "Unresolved 2B matches" for a month counts mismatches from **all** months. |
| L7 | `reconciliation.py:balance_check` | Uses asset sign convention (credit = +). For a credit-card (liability) statement the computed closing balance is wrong. |
| L8 | `reconciliation.py:candidates` | Ignores existing allocations — already fully matched journals still show as candidates. `ac` is `None` if account was removed → `TypeError`. |
| L9 | Closed periods | `close_period` blocks only `post_journal`. `add_invoice`, `stage_statement`, `allocate`, `undo`, `link_statement` still change closed months. No "reopen" function. |
| L10 | `lekha/extract/bank.py` | Direction detected by keywords (`cr`, `deposit`, `salary`) on the line; amount = first number on the line. Lines with value date/cheque no./balance columns produce wrong amounts or wrong sign. `"opening balance"` is skipped but `"closing balance"` lines are imported as transactions. |
| L11 | `lekha/extract/__init__.py` | Any description containing `"tds"` becomes Tax and sets `tds = amount` (whole debit treated as TDS). Dividend check runs after and overrides Tax. |
| L12 | `lekha/gaps.py` | "GSTIN missing" checks `amount`, but invoice rows only have `total` → the check never fires for invoices. |
| L13 | `lekha/excel.py` | Sheet "Expenses" sums **all** amounts by category, credits included. |
| L14 | `web/lib/processing.ts` | `signed<0 ? "debit" : "debit"` — both branches are debit. A single signed "Amount" column with positive values is always imported as debit; credits are never inferred from sign. |
| L15 | `web/app/api/ledger/route.ts` upsert | Returns `incoming` rows with freshly generated ids even when the row was merged into an existing one (stored id kept). Client then holds ids that do not exist. |
| L16 | `web/lib/ledger-server.ts:mutate` | Whole table is one JSON blob, read/rewritten on every insert. O(n) per write, 5 retries then hard fail; will break under concurrent uploads or a few thousand rows. |
| L17 | `web/app/api/ledger/files` | Failed multi-chunk uploads leave orphan `private-upload-parts/*`. `allowOverwrite:false` on final path means retrying the same document path always fails. Max 10 MB per file. |

### 🟡 Minor / UX

| # | Where | Issue |
|---|---|---|
| M1 | `app/streamlit_app.py:ingest_files` | `file_uploader` keeps files across reruns → every widget click re-parses all files and appends another "ingest" line to `memory.jsonl`. |
| M2 | Export tab | `open(out,"rb").read()` leaks file handle; output path `out/` is relative to the CWD. |
| M3 | Sidebar | FY list hardcoded `2025-26 … 2027-28`; month is free text with no validation. GST page default period hardcoded `2026-11`. |
| M4 | `lekha/pdf.py` | Only first two pages read in the web unlock helper (`Math.min(numPages,2)`), fine for detection but name suggests full text. |
| M5 | `lekha/db.py:load_rows` | Loads entire table then filters in Python; use SQL `WHERE`. |
| M6 | `paise()` | Rejects `"1.500"` (valid value, three-decimal representation). |

---

## 3. Suggested changes

### Priority 1 — stop losing data
1. **Fix the fingerprint** (B1, B2): key on `source file hash + row index` (like `stage_statement` already does), or include running balance / bank reference. Give invoices `date`, `amount = total`, `description = invoice_no + party`.
2. Store invoice dates (parse `Invoice Date`) so they show in FY filters (B3).
3. Add a regression test for each of B1–B3.

### Priority 2 — security
4. Move PDF passwords into the existing Fernet vault; delete `pdf_tries.txt` after migration. Distinguish `InvalidToken` (wrong passphrase) from `FileNotFoundError` (new vault). Write vault atomically (salt + ciphertext in one file, `os.replace`).
5. Web: require `LEKHA_VAULT_KEY` (fail closed if missing), never derive from the Blob token. Add a real auth check (Vercel OIDC header / signed session) in addition to Deployment Protection.
6. Move hardcoded business name and hostname to env vars.

### Priority 3 — correctness
7. Close SQLite connections (`contextlib.closing`), run schema once at startup with a `schema_version` table.
8. Fix `balance_check` sign for liabilities, period-scope `reconcile_gstr2b`, list-based (not dict) matching, guard double reversal, enforce closed periods everywhere.
9. Fix `processing.ts` direction inference (`signed<0 ? "debit" : "credit"`).
10. Bank parser: detect the column layout per bank (header row) instead of "first number on the line"; skip closing-balance lines; use balance deltas to infer direction.

### Priority 4 — architecture
11. **Bridge the two data models**: let reviewed legacy `txns` be staged into the accounting engine, so P&L / balance sheet / CA pack come from balanced journals.
12. Decide on one web backend. Code uses Vercel Blob; `web/README.md`, `.env.example`, `supabase/*.sql`, `lib/supabase.ts` and the `@supabase/supabase-js` dependency all describe/ship Supabase but are unused. Remove or implement.
13. Replace the JSON-blob "tables" with a real DB (SQLite on a volume, Postgres, or Supabase as the docs already describe).

### Priority 5 — tooling & hygiene
14. CI runs only `test_accounting.py`; change the pattern to `test_*.py` and add a `web` job (`npm ci && npm run lint && npm test`).
15. Pin dependency versions (`requirements.txt` uses `>=` only; pandas 3.x already installs).
16. Add tests for parsers (`extract/*`), `db.py`, `spend.py`, `gaps.py` — currently zero coverage.
17. `START-HERE.bat` and `run_app.bat` are duplicates; keep one.
18. Clean up README: the top section ("not inside your older projects…") is personal notes; add architecture and screenshots instead.
19. Add `.gitignore` entries for `web/node_modules`, `web/.next`, `*.sqlite`, `.lekha/`.
20. Format the dense one-line TypeScript files (`ledger-server.ts`, `route.ts`, `pdf-unlock.ts`) with Prettier — they are very hard to review.
