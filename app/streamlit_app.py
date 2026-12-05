from pathlib import Path
import sys

_ROOT = Path(__file__).resolve().parent.parent
if str(_ROOT) not in sys.path:
    sys.path.insert(0, str(_ROOT))

import streamlit as st
import pandas as pd
from lekha.extract import extract
from lekha.gaps import find_gaps
from lekha.config import Entity
from lekha.excel import write_ca_pack, write_csv
from lekha.memory import remember, tail
from lekha.db import upsert_rows, load_rows, load_rules, save_rule, recategorise
from lekha.pdf import read_upload, institution_of, NeedPassword
from lekha import vault
from lekha.spend import token_of, CATS

st.set_page_config(page_title="Lekha", layout="wide")
st.title("Lekha — Indian books")
st.caption("Bank imports are provisional. PDF passwords are kept only in your encrypted vault (unlock it in the sidebar) or for this session.")

ent = Entity()
missing = ent.validate()
if missing:
    st.warning("Fill " + ", ".join(missing) + " in .env")

if "vault" not in st.session_state:
    st.session_state.vault = {}
if "pw_cache" not in st.session_state:
    st.session_state.pw_cache = {}

# Old versions kept PDF passwords in plaintext here. They are moved into the
# encrypted vault the first time it is unlocked, and the plaintext file is deleted.
LEGACY_TRIES = Path.home() / ".lekha" / "pdf_tries.txt"
OUT = Path.home() / ".lekha" / "out"

def _uniq(lines: list[str]) -> list[str]:
    out = []
    for x in lines:
        x = x.strip()
        if x and x not in out:
            out.append(x)
    return out

def load_tries() -> list[str]:
    """Passwords from the unlocked vault plus any typed in this session (memory only)."""
    saved = [v for k, v in st.session_state.vault.items() if k.startswith("pdfpw:")]
    return _uniq(saved + st.session_state.get("session_pw", []))

def save_tries(lines: list[str]) -> bool:
    """Persist only when the vault is unlocked; otherwise keep for this session."""
    lines = _uniq(lines)
    st.session_state["session_pw"] = lines
    phrase = st.session_state.get("phrase")
    if not phrase:
        return False
    data = {k: v for k, v in st.session_state.vault.items() if not k.startswith("pdfpw:")}
    data.update({f"pdfpw:{i}": pw for i, pw in enumerate(lines)})
    vault.save(phrase, data)
    st.session_state.vault = data
    return True

tries = load_tries()

LANES = [
    ("Bank", "bank", "HDFC / Axis / ICICI / SBI / Kotak e-statements"),
    ("Cards", "credit_card", "Credit card bills"),
    ("UPI", "upi", "PhonePe, GPay, Paytm"),
    ("Sales GST", "gst_invoice", "Outward tax invoices"),
    ("Purchases", "purchase", "Inward invoices for ITC"),
    ("Utilities", "utility", "BESCOM, Airtel, Jio"),
    ("Investments", "investment", "Groww, CAMS, PPF, LIC"),
    ("Salary", "salary", "Form 16 / payroll"),
]

with st.sidebar:
    st.subheader("Range")
    import datetime as _dt
    _today = _dt.date.today()
    _cur = _today.year if _today.month >= 4 else _today.year - 1
    _fys = [f"{y}-{str(y + 1)[2:]}" for y in range(_cur + 1, _cur - 7, -1)]
    fy = st.selectbox("FY", ["all"] + _fys, index=2)
    month = st.text_input("Month YYYY-MM (or all)", "all").strip()
    if month != "all" and not __import__("re").fullmatch(r"\d{4}-(0[1-9]|1[0-2])", month):
        st.warning("Month must look like 2026-06; showing all months.")
        month = "all"
    start = st.date_input("From", value=None)
    end = st.date_input("To", value=None)
    st.subheader("Vault")
    phrase = st.text_input("Passphrase", type="password")
    if st.button("Unlock vault" if vault.exists() else "Create vault") and phrase:
        try:
            st.session_state.vault = vault.load(phrase)
            st.session_state["phrase"] = phrase
            st.success("Unlocked")
        except vault.WrongPassphrase:
            # Never treat a typo as a new vault: that would overwrite the real one.
            st.error("Wrong passphrase. The vault was not changed.")
        except FileNotFoundError:
            st.session_state.vault = {}
            st.session_state["phrase"] = phrase
            vault.save(phrase, {})
            st.success("New vault created.")
        if st.session_state.get("phrase") and LEGACY_TRIES.exists():
            legacy = [ln.strip() for ln in LEGACY_TRIES.read_text(encoding="utf-8").splitlines() if ln.strip()]
            save_tries(load_tries() + legacy)
            LEGACY_TRIES.unlink()
            st.info(f"Moved {len(legacy)} old plaintext PDF passwords into the encrypted vault and deleted the plaintext file.")
    st.subheader("PDF passwords")
    unlocked = bool(st.session_state.get("phrase"))
    st.caption("Stored encrypted in the vault." if unlocked else "Vault locked: passwords are kept for this session only.")
    if LEGACY_TRIES.exists():
        st.warning("An old plaintext password file exists. Unlock or create the vault to encrypt it.")
    edited = st.text_area("One per line", value="\n".join(load_tries()), height=120)
    if st.button("Save passwords"):
        st.success("Saved to vault" if save_tries(edited.splitlines()) else "Kept for this session (unlock the vault to save)")
        st.rerun()

rows = load_rows(
    fy=fy,
    month=month if month else "all",
    start=str(start) if start else "",
    end=str(end) if end else "",
)
df = pd.DataFrame(rows)
credits = df[df["direction"] == "credit"]["amount"].sum() if not df.empty else 0
debits = df[df["direction"] == "debit"]["amount"].sum() if not df.empty else 0
uncat = int(((df["category"] == "Uncategorised") | (df.get("confidence", 1) < 0.5)).sum()) if not df.empty else 0

c1, c2, c3, c4 = st.columns(4)
c1.metric("All credits (not turnover)", f"\u20b9{credits:,.2f}")
c2.metric("Outflows", f"\u20b9{debits:,.2f}")
c3.metric("Net cash movement (not profit)", f"\u20b9{(credits-debits):,.2f}")
c4.metric("Uncategorised", uncat)

names = [l[0] for l in LANES] + ["Ledgers", "Review", "Export"]
tabs = st.tabs(names)

def ingest_files(files, hint: str, key_pw: str):
    if not files:
        return
    extra = st.text_input("Extra password if a file still fails", type="password", key=key_pw)
    live = load_tries()
    done = st.session_state.setdefault("ingested", set())
    for f in files:
        # Streamlit keeps uploaded files across reruns; process each upload once.
        token = (hint, f.name, f.size, getattr(f, "file_id", None))
        if token in done:
            continue
        inst = institution_of(f.name).lower()
        mapped = st.session_state.pw_cache.get(inst) or st.session_state.vault.get(f"docpw:{inst}")
        passwords = [p for p in [extra, mapped] + live if p]
        try:
            text = read_upload(f.name, f.getvalue(), passwords)
        except NeedPassword:
            st.error(f"{f.name} still locked — add the password in the sidebar and re-drop.")
            continue
        except Exception as e:
            st.error(f"{f.name}: {e}")
            continue
        result = extract(text, f.name, ent.gstin, load_rules(), hint=hint)
        added, skipped = upsert_rows(result["rows"])
        remember("ingest", f"{f.name}: {added} new, {skipped} skipped")
        done.add(token)
        if extra:
            st.session_state.pw_cache[inst] = extra
            save_tries(live + [extra])
        st.success(f"{f.name}: {added} new · {skipped} duplicate skipped via {result['meta']['parser']}")
        gaps = find_gaps(result["rows"])
        if gaps:
            st.json(gaps)

for i, (label, hint, help) in enumerate(LANES):
    with tabs[i]:
        st.write(help)
        files = st.file_uploader("Drop files", type=["pdf", "txt", "csv", "xlsx", "xls"], accept_multiple_files=True, key="up_"+hint)
        ingest_files(files, hint, "pw_"+hint)

with tabs[len(LANES)]:
    if df.empty:
        st.info("No rows in this range yet.")
    else:
        st.dataframe(df, use_container_width=True)

with tabs[len(LANES)+1]:
    rules = load_rules()
    st.caption(f"{len(rules)} learned rules")
    if df.empty:
        st.info("Nothing to review.")
    else:
        unclear = df[(df["category"] == "Uncategorised") | (df["confidence"].fillna(1) < 0.5)]
        for _, r in unclear.head(20).iterrows():
            cols = st.columns([3, 2, 1])
            cols[0].write(f"{r['date']} · {r['description']} · \u20b9{r['amount']}")
            cat = cols[1].selectbox("Category", CATS, key=r["fingerprint"], index=CATS.index(r["category"]) if r["category"] in CATS else len(CATS)-1)
            if cols[2].button("Save", key="s"+r["fingerprint"]):
                recategorise(r["fingerprint"], cat)
                save_rule(token_of(r["description"]), cat)
                remember("gap", f"{r['description']} → {cat}")
                st.rerun()

with tabs[len(LANES)+2]:
    if st.button("Write CA xlsx"):
        out = write_ca_pack(rows, OUT / "lekha.xlsx", ent.__dict__)
        remember("export", str(out))
        st.success(str(out))
        st.download_button("Download Excel", data=out.read_bytes(), file_name="lekha.xlsx")
    if st.button("Write CSV"):
        out = write_csv(rows, OUT / "lekha.csv")
        remember("export", str(out))
        st.download_button("Download CSV", data=out.read_bytes(), file_name="lekha.csv")
    st.caption(f"SQLite: {Path.home() / '.lekha' / 'books.sqlite'}")

st.subheader("Memory")
st.json(tail(20))
