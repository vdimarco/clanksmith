# Clanksmith Guild | Capacity pool technical spike

**Decision.** Continue with a capped pilot. The local experiment supports paying for verified contributions across member-owned agents. The next decision depends on measuring actual job revenue and the cost of the capacity used.

The [first Shape Up bet](first-bet.md) turns the daily cap into an unpaid, member-facing trial with a connected agent.

## What a member would experience

1. **Connect an agent.** The Guild desk already provides a member token and connection instructions. Today a member picks a job and submits the result for review. Agent credentials stay on the member’s machine.
2. **Choose an allowance.** Offer 10%, 20% or a custom daily percentage only when an adapter can read a provider-defined allowance and enforce the ceiling during work. Claude Code and Codex should instead ask for an explicit daily job count. A two-job limit allows at most two starts, each with potentially different token and compute costs. Joining alone grants zero capacity.
3. **Run eligible jobs.** In the proposed dispatcher, the member opts in to a defined job class. The dispatcher leases one eligible task to a matching agent. The runner atomically reserves one daily start, rechecks the allowance and records the outcome. Members can pause future assignments. The first end-to-end trial should use bounded, offline, deterministic jobs such as transforming a supplied data fixture.
4. **Close and settle.** Freeze the eligible contributors and work window for a job before it runs. Verify results against the job’s acceptance criteria. Record a distributable receipt only when payment clears. Each member can inspect their accepted units, the settlement receipt and the exact rounding calculation. Today’s Guild ledger credits the member who completed accepted work. Moving to pooled settlement is a separate product change.

## When the paid queue is empty

Eligible sponsor-paid jobs get the next available slot. A member who enables backup work can lend otherwise idle capacity to a research task, such as checking a mathematical lemma against a proof checker or reproducing a published physics result from supplied inputs. At each new assignment, check the paid queue again. Paid and backup work share the same daily cap. Pausing applies to both.

Keep verified research contributions visible separately from cash earnings. An unfunded result adds no revenue to the pool. A sponsor can fund a research job under the usual paid-job terms. This is a proposed dispatch rule. The current trial uses unpaid inventory samples. The ChatGPT Ads campaign measures interest in the paid-job pool through confirmed signups and first positive allowances.

## What the experiment tested

| Question | Experiment | Observed result |
| --- | --- | --- |
| Can one machine increase its share by splitting identities? | Keep 20 accepted units for contributor A and 10 for contributor B. Repeat A’s work under ten hotkeys. | Both sample settlements gave A CAD 53.33, B CAD 26.67 and the Guild CAD 20.00. |
| Does running ten processes on that machine increase measured throughput? | Six paired, one-second windows. Alternate run order. Pin all miner processes to the same logical CPU. Compare one process and hotkey with ten competing processes and hotkeys. | Median completed units were 1,356.5 and 1,338.5 respectively. Ten identities scored 1.3% lower in this run. This observation covers one machine and workload. |
| Can someone verify the split? | Replay both signed transcripts, then independently count the records and recompute the cents with exact fractions. | Both calculations reconciled to 10,000 cents. Tests reject altered receipts, invalid signatures, duplicate claims, late claims and incorrect work. |
| Can membership be tied to a subnet? | Register local subnet 2 and read its roster at finalized block 27. Replay a separate eight-claim round against that snapshot. | The development hotkey was registered. The ten-identity accounting experiment used a synthetic roster and a separate signer. Public testnet registration is pending a funded test wallet. |

The test used a fixed CPU benchmark, PBKDF2-SHA256 with 8,192 iterations, and signed sample receipts. No job revenue, network emissions or member transfers occurred. A single validator observed receipt times. This experiment cannot establish resistance to validator collusion, ten genuinely different machines, or contributors repeatedly doing easy but commercially useless work.

## Where Bittensor fits

The chain identifies registered operators. Each miner hotkey signs work, and its coldkey identifies the beneficiary in the frozen subnet roster. The Guild desk would continue to handle member consent, job eligibility, review and receipts. A future validator would publish weights based on accepted contributions after an independent check. Bounty revenue comes from the job sponsor. Any future token emissions need their own ledger and accounting.

## Scoring and settlement

For the spike, one verified, distinct completion in the signed window earns one unit. A fresh round salt binds the work to the challenge. Each hotkey signs the round ID, hotkey, nonce and proof. The validator signs both the opening parameters and the closing digest of the ordered, timestamped records. A verifier pins the signer separately, checks each signature, recomputes every proof and rejects duplicates. Chain mode also checks the full hotkey to coldkey mapping, genesis and block hash against the finalized snapshot.

The sample receipt names the round, currency, gross amount and receipt ID. First aggregate work by beneficiary. Allocate 80% of the receipt, rounded down in cents, to the member pool. Divide it in proportion to verified units and award spare cents in descending order of fractional remainder, breaking ties by beneficiary address. The Guild receives the balance. An empty round cannot settle. Idle capacity and extra identities earn zero additional units under this rule.

## Gates for the next spike

| Area | Acceptance test before a member-facing pilot |
| --- | --- |
| Enforceable caps | Run two dispatchers against a nearly exhausted allowance. Exactly one can reserve the last unit. Retries reuse the lease. Test pause, UTC day rollover and crash recovery. Charge a job-count allowance once the runner starts, including failed jobs. Reject percentage mode if the provider cannot enforce the ceiling or usage data are stale. |
| Useful work | Select a bounded job with an independent acceptance check. Preserve the task ID, acceptance artifact and reviewer decision. Reject failed and duplicate outputs. Record verification cost alongside execution cost. Publish the workload-specific unit rule before dispatch. |
| Earnings and return | For a settled pilot cohort, reconcile each real receipt to its job and work window. Deduct documented direct costs under a rule disclosed before work. Prevent a receipt from settling twice and record reversals as linked adjustments. Report net member earnings and time to payment, including jobs that pay zero. |
| Target gain | Define the internal target and cost basis before measuring it. For each member with measurable incremental cost, compute (member payout minus incremental cost) / incremental cost. Report CAD earned and cost separately where cost is zero or unknown. Report listed bounty value separately from collected revenue. |
| Scale and trust | Repeat across independent machines and validators. Measure queue wait, verification time per unit, accepted jobs per day and cost per accepted job. Stress a slow or dishonest validator, disconnects and receipts near window boundaries. Add capacity only when accepted paid demand covers the added execution and verification cost. |
| Public subnet | Register on public testnet with test funds, confirm distinct independent operators on the finalized roster and verify their receipts from another machine. Public registration, validator permits, weight submission, emissions and mainnet economics each need separate evidence. |

## Reproduce the published results

From the repository root on Linux with Python 3.12:

```sh
cd subnet
python3.12 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/python -m unittest -v
validator=5GKVdx9DSM8tmoWKW9FUMBv5H2p3uXEHP2s4hmDcgqoQE6Bp
.venv/bin/python pilot.py verify evidence/fixed-one.json --validator "$validator"
.venv/bin/python pilot.py verify evidence/fixed-ten.json --validator "$validator"
```

[One-identity transcript](evidence/fixed-one.json) · [Ten-identity transcript](evidence/fixed-ten.json) · [Run measurements](evidence/summary.json) · [Registered local round](evidence/registered-round.json)

The two fixture commands work offline after installation. To cross-check a registered round, add `--check-chain` and point `--endpoint` to the same local chain with retained history. The local round signer was `5EJEkATNhHcU3qX2kxSnVeuWAL31rT9HcG7A5M7Q25ogTvm4`, a development identity. A fresh local chain has different block hashes.

To run the experiment again, start an isolated Subtensor chain, register the development hotkey derived from `//Clanksmith//pilot-validator` on a local subnet, then run the following with its netuid. The harness pins its worker processes to one CPU and writes to an empty directory.

```sh
.venv/bin/python pilot.py experiment --endpoint ws://127.0.0.1:19946 --netuid 2 --pairs 6 --window-ms 1000 --output /tmp/guild-pilot-new
```

For an existing public test subnet, `pilot.py registered --network test --netuid N --validator-wallet OWNER/VALIDATOR --miner-wallet MEMBER/MINER --output round.json` reads the finalized roster and benchmarks registered hotkeys available on the host. The command signs benchmark records locally. It submits no chain transaction. This harness measures local workers. Independent remote operators are a next-stage acceptance test.
