# Lekha web

A single-owner bookkeeping site built with Next.js. It has two sections, **Upload** and **Dashboard**, plus Settings (⚙).

- **No login page.** On Vercel, access is protected by Vercel Deployment Protection (Vercel Authentication). The API also refuses to answer on any host that is not listed in `LEKHA_ALLOWED_HOSTS` (default `lekha-online.vercel.app`).
- **Storage:**
  - On Vercel, private Vercel Blob: one JSON file per table, plus the original documents.
  - Locally, `web/.data/`.
- **Parsing** happens in the browser (PDF.js). PDF passwords leave the browser only if you choose to save them; they are then encrypted with `LEKHA_VAULT_KEY` (AES-256-GCM).
- **Accounting:** `lib/accounting.ts` posts every transaction, invoice and opening balance as a balanced journal in integer paise. All reports are built from these journals.

## Code map
| File | Purpose |
|---|---|
| `lib/ingest.ts` | Upload pipeline: hash → unlock → detect → store → parse → save |
| `lib/pdf-transactions.ts`, `lib/processing.ts` | Statement parsers (PDF columns, running balance, CSV/XLSX) |
| `lib/auto-invoice.ts`, `lib/auto-document.ts` | Invoice reader; document, account and book detection |
| `lib/categories.ts` | Categories → ledger accounts, auto-categorisation rules |
| `lib/accounting.ts` | Postings, trial balance, P&L, balance sheet, GST, ageing, ledgers |
| `lib/matching.ts` | Links receipts/payments to invoices (TDS-aware) |
| `lib/exports.ts` | CA pack Excel, summary PDF, CSV, month ZIP |
| `lib/store.ts`, `app/api/*` | Storage, ledger API, chunked file upload, password vault |

## Environment variables
| Name | Needed | Purpose |
|---|---|---|
| `BLOB_READ_WRITE_TOKEN` | On Vercel | Added automatically when you connect Blob storage |
| `LEKHA_VAULT_KEY` | To save PDF passwords | 16+ characters of random text; if it is missing, passwords are never saved |
| `LEKHA_ALLOWED_HOSTS` | Optional | Hostnames the site answers on |

## Limits
- Scanned (image-only) PDFs need OCR, which is not built in yet. Upload the CSV/XLSX export instead.
- Maximum file size is 20 MB. Statement PDFs can have up to 60 pages.
- GST figures are working papers, not a return. Match them with GSTR-2B before filing.
