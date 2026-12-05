"""Encrypted local vault (Fernet + PBKDF2). Secrets are never written as plaintext.

The salt and ciphertext live in ONE file, written atomically, so a crash can
never leave a salt that does not match the ciphertext. The older two-file
layout (vault.bin + salt) is still read and is upgraded on the next save.
"""
from __future__ import annotations

import base64
import json
import os
from pathlib import Path

from cryptography.fernet import Fernet, InvalidToken
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC

HOME = Path.home() / ".lekha"
VAULT = HOME / "vault.json"
LEGACY_VAULT = HOME / "vault.bin"
LEGACY_SALT = HOME / "salt"
ITERATIONS = 390_000


class WrongPassphrase(Exception):
    """The vault exists but the passphrase does not open it."""


def _fernet(passphrase: str, salt: bytes, iterations: int) -> Fernet:
    kdf = PBKDF2HMAC(algorithm=hashes.SHA256(), length=32, salt=salt, iterations=iterations)
    return Fernet(base64.urlsafe_b64encode(kdf.derive(passphrase.encode())))


def exists() -> bool:
    return VAULT.exists() or (LEGACY_VAULT.exists() and LEGACY_SALT.exists())


def save(passphrase: str, secrets: dict[str, str]) -> None:
    if not passphrase:
        raise ValueError("A passphrase is required")
    HOME.mkdir(parents=True, exist_ok=True)
    salt = os.urandom(16)
    token = _fernet(passphrase, salt, ITERATIONS).encrypt(json.dumps(secrets).encode())
    payload = {"v": 2, "kdf": "pbkdf2-sha256", "iterations": ITERATIONS,
               "salt": base64.b64encode(salt).decode(), "token": token.decode()}
    tmp = VAULT.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload), encoding="utf-8")
    os.replace(tmp, VAULT)  # atomic on Windows and POSIX
    for old in (LEGACY_VAULT, LEGACY_SALT):
        old.unlink(missing_ok=True)


def load(passphrase: str) -> dict[str, str]:
    """Return the secrets. FileNotFoundError if there is no vault, WrongPassphrase if it will not open."""
    if VAULT.exists():
        payload = json.loads(VAULT.read_text(encoding="utf-8"))
        salt = base64.b64decode(payload["salt"])
        f = _fernet(passphrase, salt, int(payload.get("iterations", ITERATIONS)))
        token = payload["token"].encode()
    elif LEGACY_VAULT.exists() and LEGACY_SALT.exists():
        f = _fernet(passphrase, LEGACY_SALT.read_bytes(), 120_000)
        token = LEGACY_VAULT.read_bytes()
    else:
        raise FileNotFoundError("No vault yet")
    try:
        return json.loads(f.decrypt(token))
    except InvalidToken as exc:
        raise WrongPassphrase("Passphrase does not open the vault") from exc
