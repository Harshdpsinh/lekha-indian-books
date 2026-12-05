import re
from datetime import datetime

DATE = re.compile(r"\b(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})\b")
AMT = re.compile(r"(\d{1,3}(?:,\d{2,3})+(?:\.\d{2})?|\d+\.\d{2})")

def _date(s: str) -> str | None:
    m = DATE.search(s)
    if not m:
        return None
    d, mo, y = int(m[1]), int(m[2]), int(m[3])
    if y < 100:
        y += 2000
    try:
        return datetime(y, mo, d).date().isoformat()
    except ValueError:
        return None

def _amt(s: str) -> float:
    return float(s.replace(",", ""))

SUMMARY = re.compile(r"opening balance|closing balance|balance b/?f|balance c/?f|brought forward|carried forward|statement summary", re.I)

def parse_bank(text: str, own_gstin: str = "") -> list[dict]:
    """Dated statement lines. When a line carries amount + running balance, the
    balance movement decides debit/credit and the balance is never mistaken for
    the amount."""
    rows = []
    prev_balance = None
    for line in text.splitlines():
        if SUMMARY.search(line):
            nums = AMT.findall(line)
            if nums and re.search(r"opening|b/?f|brought", line, re.I):
                prev_balance = _amt(nums[-1])
            continue
        dt = _date(line)
        if not dt:
            continue
        amounts = [_amt(x) for x in AMT.findall(DATE.sub(" ", line))]
        if not amounts:
            continue
        credit = bool(re.search(r"\b(cr|deposit|salary|neft cr|by transfer|received)\b", line, re.I))
        amount = amounts[0]
        if len(amounts) >= 2:
            balance = amounts[-1]
            amount = amounts[-2]
            if prev_balance is not None and abs(abs(balance - prev_balance) - amount) < 0.005:
                credit = balance > prev_balance
            prev_balance = balance
        desc = DATE.sub("", line)
        desc = AMT.sub(" ", desc)
        desc = re.sub(r"\s+", " ", desc).strip()
        rows.append({
            "date": dt,
            "description": desc[:80],
            "amount": amount,
            "direction": "credit" if credit else "debit",
            "source": "bank",
        })
    return rows
