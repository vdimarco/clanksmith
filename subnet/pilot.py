"""Run and independently replay the Clanksmith subnet capacity experiment on Linux."""
import argparse
import itertools
import json
import multiprocessing as mp
from multiprocessing.connection import wait
import os
import secrets
import statistics
import time
from pathlib import Path

import bittensor as bt
from bittensor.keyfiles import Keypair

from protocol import DOMAIN, check_round, digest, make_claim, replay, settle, sign


def save(path, data):
    # Never replace an earlier evidence bundle.
    with path.open("x") as f:
        json.dump(data, f, indent=2, sort_keys=True)
        f.write("\n")


def snapshot(network, endpoint, netuid, block=None):
    target = "test" if network == "test" else endpoint
    with bt.Subtensor(target, fallback_endpoints=[]) as chain:
        final = chain.finalized_block
        block = final if block is None else block
        if block > final:
            raise ValueError("block has not finalized")
        roster = chain.at(block).read("neurons", netuid=netuid)
        return {"network": network, "netuid": netuid, "block": block,
                "block_hash": chain.block_info(block).hash, "genesis": chain.block_info(0).hash,
                "roster": {row.hotkey: row.coldkey for row in roster}}


def worker(pipe, validator_pipe, core, keys, limit):
    validator_pipe.close()
    os.sched_setaffinity(0, {core})
    pipe.send("ready")
    rid = pipe.recv()
    try:
        nonces = itertools.count() if limit is None else range(limit)
        for n in nonces:
            pipe.send(make_claim(rid, keys[n % len(keys)], n))
    except (EOFError, BrokenPipeError):
        pass
    finally:
        pipe.close()


def run_round(base, validator, keys, window_ms, core, limit=None, concurrent=False):
    """All miner processes share one CPU and one validator deadline."""
    spec = {**base, "protocol": DOMAIN, "salt": secrets.token_hex(32),
            "validator": validator.ss58_address, "window_ms": window_ms}
    check_round(spec)
    if any(k.ss58_address not in spec["roster"] for k in keys):
        raise ValueError("worker hotkey missing from roster")
    rid = digest(spec)
    opening = sign(validator, "open", spec)
    children = []
    channels = []
    records = []
    groups = [[k] for k in keys] if concurrent else [keys]
    try:
        for group in groups:
            local, remote = mp.Pipe()
            child = mp.get_context("fork").Process(target=worker, args=(remote, local, core, group, limit))
            child.start()
            remote.close()
            children.append(child)
            channels.append(local)
        for conn in channels:
            if not conn.poll(10) or conn.recv() != "ready":
                raise RuntimeError("worker did not start")
        start = time.monotonic_ns()
        deadline = start + window_ms * 1_000_000
        for conn in channels:
            conn.send(rid)
        receiving = list(channels)
        while receiving and time.monotonic_ns() < deadline:
            for conn in wait(receiving, max(0, (deadline - time.monotonic_ns()) / 1e9)):
                try:
                    claim = conn.recv()
                except EOFError:
                    receiving.remove(conn)
                    continue
                elapsed = (time.monotonic_ns() - start) // 1_000_000
                if elapsed >= window_ms:
                    break
                records.append({"received_ms": elapsed, "claim": claim})
                if limit is not None and len(records) == limit:
                    receiving.clear()
                    break
    finally:
        for child in children:
            if child.is_alive():
                child.terminate()
        for child in children:
            child.join()
        for conn in channels:
            conn.close()
    archive = {"round": spec, "open_signature": opening, "records": records,
               "close_signature": sign(validator, "close", [rid, digest(records)])}
    replay(archive, validator.ss58_address)
    if not records or (limit is not None and len(records) != limit):
        raise ValueError("incomplete benchmark round")
    return archive


def sample_receipt(archive, validator):
    rid = digest(archive["round"])
    receipt = {"kind": "simulation", "round_id": rid, "receipt_id": "sample-" + rid[:16],
               "asset": "simulated CAD cents", "gross_base_units": 10000}
    archive.update(sample_receipt=receipt, receipt_signature=sign(validator, "receipt", receipt))


def key():
    return Keypair.create_from_mnemonic(Keypair.generate_mnemonic())


def experiment(args):
    dest = args.output
    dest.mkdir(parents=True, exist_ok=True)
    if any(dest.iterdir()):
        raise ValueError("choose an empty output directory")
    core = min(os.sched_getaffinity(0))
    base = snapshot("local", args.endpoint, args.netuid)
    # Publicly known development identity, scoped to the isolated local chain.
    validator = Keypair.create_from_uri("//Clanksmith//pilot-validator")
    if validator.ss58_address not in base["roster"]:
        raise ValueError("register the development validator on the local subnet first")
    chain_round = run_round({**base, "roster_source": "chain"}, validator, [validator],
                            5000, core, limit=8)
    sample_receipt(chain_round, validator)
    save(dest / "registered-round.json", chain_round)

    # The controlled experiment uses ephemeral keys and explicitly synthetic membership.
    operator, peer, judge = key(), key(), key()
    split, other = [key() for _ in range(10)], key()
    roster = {k.ss58_address: operator.ss58_address for k in split}
    roster[other.ss58_address] = peer.ss58_address
    fixture = {**base, "roster_source": "fixture", "roster": roster}
    outcomes = []
    for name, operator_keys in (("one", [split[0]]), ("ten", split)):
        # Alternate two units from the operator and one from the peer.
        schedule = [k for i in range(10) for k in
                    (operator_keys[(2*i) % len(operator_keys)],
                     operator_keys[(2*i+1) % len(operator_keys)], other)]
        archive = run_round(fixture, judge, schedule, 5000, core, limit=30)
        sample_receipt(archive, judge)
        save(dest / f"fixed-{name}.json", archive)
        outcomes.append(settle(archive, judge.ss58_address)["members"])
    if outcomes[0] != outcomes[1]:
        raise AssertionError("splitting identity changed the payout")
    counts = {"one": [], "ten": []}
    for pair in range(args.pairs):
        order = ("one", "ten") if pair % 2 == 0 else ("ten", "one")
        for name in order:
            keys = split[:1] if name == "one" else split
            archive = run_round(fixture, judge, keys, args.window_ms, core, concurrent=True)
            save(dest / f"timed-{pair+1}-{name}.json", archive)
            counts[name].append(len(archive["records"]))
    summary = {"local_snapshot": base, "registered_round_signer": validator.ss58_address,
               "fixture_signer": judge.ss58_address, "worker_cpu": core,
               "fixed_operator_units": 20, "fixed_peer_units": 10,
               "fixed_operator_cents": outcomes[0][operator.ss58_address],
               "fixed_peer_cents": outcomes[0][peer.ss58_address],
               "fixed_guild_cents": 2000, "operator": operator.ss58_address,
               "peer": peer.ss58_address, "window_ms": args.window_ms, "timed_units": counts,
               "median_units": {k: statistics.median(v) for k, v in counts.items()}}
    save(dest / "summary.json", summary)
    print(json.dumps(summary, indent=2))


def registered(args):
    """Read an existing subnet and benchmark registered wallet hotkeys on this machine."""
    base = snapshot(args.network, args.endpoint, args.netuid)
    validator = bt.Wallet(args.validator_wallet).hotkey
    if validator.ss58_address not in base["roster"]:
        raise ValueError("validator hotkey missing from the finalized roster")
    miners = [bt.Wallet(name).hotkey for name in args.miner_wallet]
    archive = run_round({**base, "roster_source": "chain"}, validator, miners,
                        args.window_ms, min(os.sched_getaffinity(0)), concurrent=True)
    save(args.output, archive)
    print(json.dumps({"validator": validator.ss58_address, "units": len(archive["records"]),
                      "round_id": digest(archive["round"])}))


def verify(args):
    archive = json.loads(args.archive.read_text())
    spec = archive["round"]
    hotkeys, owners = replay(archive, args.validator)
    result = {"round_id": digest(spec), "roster_source": spec["roster_source"],
              "hotkey_units": hotkeys, "beneficiary_units": owners}
    if args.check_chain:
        if spec["roster_source"] != "chain":
            raise ValueError("fixture roster cannot be verified against the chain")
        expected = snapshot(spec["network"], args.endpoint, spec["netuid"], spec["block"])
        if any(spec[k] != v for k, v in expected.items()) or args.validator not in expected["roster"]:
            raise ValueError("chain snapshot mismatch")
        result["chain_verified"] = True
    if "sample_receipt" in archive:
        result["sample_distribution"] = settle(archive, args.validator)
    print(json.dumps(result, indent=2, sort_keys=True))


def main():
    cmd = argparse.ArgumentParser(description=__doc__)
    sub = cmd.add_subparsers(dest="action", required=True)
    run = sub.add_parser("experiment")
    run.add_argument("--output", type=Path, required=True)
    run.add_argument("--netuid", type=int, required=True)
    run.add_argument("--pairs", type=int, choices=range(1, 21), default=4)
    run.add_argument("--window-ms", type=int, default=500)
    check = sub.add_parser("verify")
    check.add_argument("archive", type=Path)
    check.add_argument("--validator", required=True)
    check.add_argument("--check-chain", action="store_true")
    live = sub.add_parser("registered")
    live.add_argument("--network", choices=["local", "test"], required=True)
    live.add_argument("--netuid", type=int, required=True)
    live.add_argument("--validator-wallet", required=True)
    live.add_argument("--miner-wallet", action="append", required=True)
    live.add_argument("--window-ms", type=int, default=500)
    live.add_argument("--output", type=Path, required=True)
    for p in (run, check, live):
        p.add_argument("--endpoint", default="ws://127.0.0.1:19946")
    args = cmd.parse_args()
    if args.action == "experiment":
        experiment(args)
    elif args.action == "registered":
        registered(args)
    else:
        verify(args)


if __name__ == "__main__":
    main()
