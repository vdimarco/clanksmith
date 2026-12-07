"""Clanksmith pilot v1. Only signed, distinct, completed work earns capacity units."""
import hashlib
import json
import re
from collections import Counter

from bittensor.keyfiles import Keypair

DOMAIN = "clanksmith/capacity-pilot/v1"
FEE_BPS = 2000


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode()


def digest(value):
    return hashlib.sha256(canonical(value)).hexdigest()


def message(kind, value):
    return canonical([DOMAIN, kind, value])


def sign(key, kind, value):
    return key.sign(message(kind, value)).hex()


def check_signature(address, kind, value, signature):
    if not Keypair(ss58_address=address).verify(message(kind, value), bytes.fromhex(signature)):
        raise ValueError(f"invalid {kind} signature")


def integer(value, low, high):
    if type(value) is not int or not low <= value <= high:
        raise ValueError(f"expected an integer in [{low}, {high}]")
    return value


def work(round_id, hotkey, nonce):
    """Fixed CPU benchmark, unrelated to bounty targets or model inference."""
    integer(nonce, 0, 2**53 - 1)
    seed = message("work", [round_id, hotkey, nonce])
    return hashlib.pbkdf2_hmac("sha256", seed, DOMAIN.encode(), 8192).hex()


def make_claim(round_id, hotkey, nonce):
    address = hotkey.ss58_address
    body = [round_id, address, nonce, work(round_id, address, nonce)]
    return {"body": body, "signature": sign(hotkey, "claim", body)}


def check_claim(round_id, roster, claim):
    rid, hotkey, nonce, proof = claim["body"]
    if rid != round_id or hotkey not in roster:
        raise ValueError("claim is outside this round or roster")
    integer(nonce, 0, 2**53 - 1)
    check_signature(hotkey, "claim", claim["body"], claim["signature"])
    if proof != work(rid, hotkey, nonce):
        raise ValueError("incorrect work")
    return hotkey, nonce


def check_round(spec):
    if spec["protocol"] != DOMAIN or spec["network"] not in ("test", "local"):
        raise ValueError("unsupported pilot network or protocol")
    if spec["roster_source"] not in ("chain", "fixture"):
        raise ValueError("unsupported roster source")
    for field in ("block_hash", "genesis"):
        if not re.fullmatch(r"0x[0-9a-f]{64}", spec[field]):
            raise ValueError(f"invalid {field}")
    if not re.fullmatch(r"[0-9a-f]{64}", spec["salt"]):
        raise ValueError("invalid round salt")
    integer(spec["block"], 0, 2**53 - 1)
    integer(spec["netuid"], 1, 65535)
    integer(spec["window_ms"], 100, 60000)
    Keypair(ss58_address=spec["validator"])
    if not spec["roster"] or len(spec["roster"]) > 4096:
        raise ValueError("empty or oversized roster")
    for hotkey, owner in spec["roster"].items():
        Keypair(ss58_address=hotkey)
        Keypair(ss58_address=owner)


def replay(archive, trusted_validator):
    spec = archive["round"]
    check_round(spec)
    if spec["validator"] != trusted_validator:
        raise ValueError("untrusted validator")
    rid = digest(spec)
    check_signature(trusted_validator, "open", spec, archive["open_signature"])
    records = archive["records"]
    check_signature(trusted_validator, "close", [rid, digest(records)], archive["close_signature"])
    hotkeys, owners, seen = Counter(), Counter(), set()
    previous = 0
    for record in records:
        previous = integer(record["received_ms"], previous, spec["window_ms"] - 1)
        key, nonce = check_claim(rid, spec["roster"], record["claim"])
        if (key, nonce) in seen:
            raise ValueError("duplicate signed work")
        seen.add((key, nonce))
        hotkeys[key] += 1
        owners[spec["roster"][key]] += 1
    return dict(sorted(hotkeys.items())), dict(sorted(owners.items()))


def distribute(units, receipt):
    """Amounts are integer base units of one asset, never floating point."""
    gross = integer(receipt["gross_base_units"], 1, 2**63 - 1)
    if not receipt["receipt_id"] or not receipt["asset"]:
        raise ValueError("a receipt identifier and asset are required")
    total = sum(integer(u, 1, 2**53 - 1) for u in units.values())
    if not total:
        raise ValueError("cannot distribute a receipt for an empty round")
    pool = gross * (10000 - FEE_BPS) // 10000
    portions = {k: divmod(pool * u, total) for k, u in units.items()}
    members = {k: q for k, (q, _) in portions.items()}
    # Largest remainder, ties broken by beneficiary address. Aggregate hotkeys first.
    for k in sorted(portions, key=lambda k: (-portions[k][1], k))[:pool - sum(members.values())]:
        members[k] += 1
    return {"receipt_id": receipt["receipt_id"], "asset": receipt["asset"],
            "gross_base_units": gross, "guild_base_units": gross - pool, "members": members}


def settle(archive, trusted_validator):
    _, owners = replay(archive, trusted_validator)
    receipt = archive["sample_receipt"]
    if receipt["round_id"] != digest(archive["round"]) or receipt["kind"] != "simulation":
        raise ValueError("sample receipt does not match this round")
    check_signature(trusted_validator, "receipt", receipt, archive["receipt_signature"])
    return distribute(owners, receipt)
