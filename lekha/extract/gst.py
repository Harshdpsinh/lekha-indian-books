import re
from datetime import datetime

GSTIN = re.compile(r"\b\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9]\b")

def _money(text: str, label: str) -> float | None:
    m = re.search(label + r"[:\s]*₹?\s*([\d,]+(?:\.\d{2})?)", text, re.I)
    return float(m[1].replace(",", "")) if m else None

_MONTHS = {m: i for i, m in enumerate(["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"], 1)}

def _invoice_date(text: str) -> str | None:
    m = re.search(r"(?:invoice\s*)?date[d]?\s*[:\-]?\s*(\d{1,2})[/\-. ](\d{1,2}|[A-Za-z]{3,9})[/\-. ,]+(\d{2,4})", text, re.I)
    if not m:
        m = re.search(r"\b(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})\b", text)
    if not m:
        return None
    d, mo, y = m.group(1), m.group(2), int(m.group(3))
    month = int(mo) if mo.isdigit() else _MONTHS.get(mo[:3].lower())
    if not month:
        return None
    if y < 100:
        y += 2000
    try:
        return datetime(y, month, int(d)).date().isoformat()
    except ValueError:
        return None

def parse_gst_invoice(text: str, own_gstin: str = "") -> list[dict]:
    gstins = GSTIN.findall(text.upper())
    party = next((g for g in gstins if g != own_gstin.upper()), gstins[0] if gstins else None)
    outward = bool(re.search(r"outward|sales invoice|billed to", text, re.I))
    taxable = _money(text, "taxable")
    total = _money(text, "grand total") or _money(text, "total")
    inv = re.search(r"invoice\s*(?:no|number)[:\s]*([A-Z0-9/-]+)", text, re.I)
    register = "sales" if outward else "purchase"
    tax = (_money(text, "cgst") or 0) + (_money(text, "sgst") or 0) + (_money(text, "igst") or 0)
    if total is None and taxable is not None:
        total = taxable + tax
    number = inv.group(1) if inv else None
    return [{
        "date": _invoice_date(text),
        "description": " ".join(x for x in ("Invoice", number or "", party or "") if x),
        "amount": total,
        "direction": "credit" if register == "sales" else "debit",
        "gstin": party,
        "invoice_no": number,
        "taxable": taxable,
        "cgst": _money(text, "cgst") or 0,
        "sgst": _money(text, "sgst") or 0,
        "igst": _money(text, "igst") or 0,
        "total": total,
        "register": register,
        "source": "gst_invoice",
    }]
