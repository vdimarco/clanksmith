import copy
import json
import unittest
from collections import Counter
from fractions import Fraction
from pathlib import Path

from pilot import key
from protocol import check_claim, digest, distribute, make_claim, replay, settle, sign

EVIDENCE = Path(__file__).parent / "evidence"
FIXTURE_SIGNER = "5GKVdx9DSM8tmoWKW9FUMBv5H2p3uXEHP2s4hmDcgqoQE6Bp"


class PilotTests(unittest.TestCase):
    def setUp(self):
        self.archive = json.loads((EVIDENCE / "fixed-ten.json").read_text())
        self.summary = json.loads((EVIDENCE / "summary.json").read_text())

    def test_independent_member_reconciliation(self):
        # A separate calculation reads individual signed records and uses exact fractions.
        for name, identities in (("one", 2), ("ten", 11)):
            evidence = json.loads((EVIDENCE / f"fixed-{name}.json").read_text())
            shares = Counter()
            roster = evidence["round"]["roster"]
            for record in evidence["records"]:
                shares[roster[record["claim"]["body"][1]]] += 1
            self.assertEqual(len({r["claim"]["body"][1] for r in evidence["records"]}), identities)
            self.assertEqual(shares, {self.summary["operator"]: 20, self.summary["peer"]: 10})
            result = settle(evidence, FIXTURE_SIGNER)
            expected = {owner: round(Fraction(count * 8000, 30)) for owner, count in shares.items()}
            self.assertEqual(result["members"], expected)
            self.assertEqual(sum(expected.values()) + result["guild_base_units"], 10000)

    def test_receipt_binding_and_signature(self):
        for field, value in (("round_id", "0"*64), ("gross_base_units", 9999)):
            evidence = copy.deepcopy(self.archive)
            evidence["sample_receipt"][field] = value
            with self.assertRaises(ValueError):
                settle(evidence, FIXTURE_SIGNER)

    def test_untrusted_signer_and_changed_transcript(self):
        with self.assertRaises(ValueError):
            replay(self.archive, self.summary["peer"])
        self.archive["records"].reverse()
        with self.assertRaises(ValueError):
            replay(self.archive, FIXTURE_SIGNER)

    def test_duplicate_and_late_signed_records(self):
        judge, miner = key(), key()
        spec = dict(self.archive["round"], validator=judge.ss58_address,
                    roster={miner.ss58_address: self.summary["operator"]})
        rid = digest(spec)
        claim = make_claim(rid, miner, 0)
        entry = {"received_ms": 1, "claim": claim}
        for records in ([entry, entry], [dict(entry, received_ms=spec["window_ms"])]):
            evidence = {"round": spec, "open_signature": sign(judge, "open", spec),
                        "records": records, "close_signature": sign(judge, "close", [rid, digest(records)])}
            with self.assertRaises(ValueError):
                replay(evidence, judge.ss58_address)

    def test_wrong_round_hotkey_and_work(self):
        miner = key()
        rid = digest(self.archive["round"])
        claim = make_claim(rid, miner, 0)
        roster = {miner.ss58_address: self.summary["operator"]}
        for other_id, other_roster in ((rid, {}), ("x", roster)):
            with self.assertRaises(ValueError):
                check_claim(other_id, other_roster, claim)
        claim["body"][-1] = "bad proof"
        claim["signature"] = sign(miner, "claim", claim["body"])
        with self.assertRaisesRegex(ValueError, "incorrect work"):
            check_claim(rid, roster, claim)

    def test_rounding_and_empty_round(self):
        receipt = dict(self.archive["sample_receipt"], gross_base_units=3)
        self.assertEqual(distribute({"b": 1, "a": 1, "c": 1}, receipt)["members"],
                         {"a": 1, "b": 1, "c": 0})
        with self.assertRaises(ValueError):
            distribute({}, receipt)


if __name__ == "__main__":
    unittest.main()
