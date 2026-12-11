//! Testnet credit score for Clanksmith.
//!
//! Scores come from cross-contract reads of the locked hire contract and the locked appeals
//! contract. A caller cannot submit a pass, a fail, or a jury result. The mainnet escrow is not
//! writable from testnet, so it is not a source here. The public board reads mainnet itself.
use near_sdk::json_types::U128;
use near_sdk::serde::Deserialize;
use near_sdk::serde_json::{json, Value};
use near_sdk::store::{LookupMap, Vector};
use near_sdk::{env, near, require, AccountId, Gas, NearToken, PanicOnDefault, Promise, PromiseError};

const HIRE: &str = "v2-contract-mwfheysi.testnet";
const APPEALS: &str = "popa-mwfhb3x4.testnet";

pub const PASS_W: i64 = 10;
pub const FAIL_W: i64 = 8;
pub const WIN_W: i64 = 15;
pub const LOSS_W: i64 = 12;
pub const BASE_BUDGET: u128 = 20_000_000_000_000_000_000_000;
pub const STEP_BUDGET: u128 = 20_000_000_000_000_000_000_000;
pub const NEG_BUDGET: u128 = 10_000_000_000_000_000_000_000;
pub const DEPOSIT_ZERO: u128 = 50_000_000_000_000_000_000_000;
pub const DEPOSIT_STEP: u128 = 4_000_000_000_000_000_000_000;
pub const DEPOSIT_FLOOR: u128 = 1_000_000_000_000_000_000_000;

const GAS_VIEW: Gas = Gas::from_tgas(80);
const GAS_CB: Gas = Gas::from_tgas(40);

#[derive(Deserialize)]
#[serde(crate = "near_sdk::serde")]
pub struct InReceipt {
    seller: AccountId,
    price: U128,
    pass: bool,
    payout: String,
}

#[derive(Deserialize)]
#[serde(crate = "near_sdk::serde")]
pub struct InDispute {
    worker: AccountId,
    price: U128,
    status: String,
}

const HIRE_SOURCE: usize = 0;
const APPEAL_SOURCE: usize = 1;
const JURY_SOURCE: usize = 2;

#[near(serializers = [borsh])]
#[derive(Clone, Default)]
struct Snapshot {
    generation: u64,
    published: u64,
    slot: bool,
    next: u32,
    count: u32,
    height: u64,
}

impl Snapshot {
    fn start(&mut self) {
        self.generation += 1;
        self.next = 0;
    }
    fn finish(&mut self) {
        self.published = self.generation;
        self.slot = !self.slot;
        self.count = self.next;
        self.height = env::block_height();
    }
    fn accepts(&self, generation: u64, from: u32) -> bool {
        generation == self.generation && generation != self.published && from == self.next
    }
}

#[near(serializers = [borsh])]
#[derive(Clone)]
struct Stake {
    agent: AccountId,
    budget: u128,
    deposit: u128,
    refunded: bool,
}

#[near(serializers = [borsh])]
#[derive(Default, Clone)]
pub struct Totals {
    passes: u32,
    fails: u32,
    jury_wins: u32,
    jury_losses: u32,
    earned: u128,
}

pub fn score_of(t: &Totals) -> i64 {
    t.passes as i64 * PASS_W + t.jury_wins as i64 * WIN_W - t.fails as i64 * FAIL_W - t.jury_losses as i64 * LOSS_W
}

pub fn limits_from_score(score: i64) -> (u128, u128) {
    if score >= 0 {
        let s = score as u128;
        let max_budget = BASE_BUDGET + s * STEP_BUDGET;
        let cut = s * DEPOSIT_STEP;
        let mut min_deposit = if DEPOSIT_ZERO > cut { DEPOSIT_ZERO - cut } else { 0 };
        if min_deposit < DEPOSIT_FLOOR { min_deposit = DEPOSIT_FLOOR; }
        (max_budget, min_deposit)
    } else {
        let n = (-score) as u128;
        (NEG_BUDGET, DEPOSIT_ZERO + n * DEPOSIT_STEP)
    }
}

fn hire_id() -> AccountId { HIRE.parse().unwrap() }
fn appeals_id() -> AccountId { APPEALS.parse().unwrap() }

#[near(contract_state)]
#[derive(PanicOnDefault)]
pub struct Contract {
    agents: Vector<AccountId>,
    index: LookupMap<AccountId, u32>,
    snapshots: [Snapshot; 3],
    scores: LookupMap<(u8, bool, u32), (u64, Totals)>,
    stakes: Vector<Stake>,
    probes: u32,
}

#[near]
impl Contract {
    #[init]
    pub fn new() -> Self {
        require!(env::predecessor_account_id() == env::current_account_id(), "contract only");
        Self {
            agents: Vector::new(b"a"),
            index: LookupMap::new(b"i"),
            scores: LookupMap::new(b"v"),
            snapshots: Default::default(),
            stakes: Vector::new(b"s"),
            probes: 0,
        }
    }

    /// Start at zero, then request pages in order. A short page publishes the completed snapshot.
    pub fn pull_hire(&mut self, from: u32) -> Promise {
        let snapshot = &mut self.snapshots[HIRE_SOURCE];
        if from == 0 { snapshot.start(); }
        require!(snapshot.accepts(snapshot.generation, from), "pull pages in order");
        Promise::new(hire_id()).function_call(
            "get_receipts",
            json!({ "from": from, "limit": 50 }).to_string().into_bytes(),
            NearToken::from_yoctonear(0),
            GAS_VIEW,
        ).then(Self::ext(env::current_account_id()).with_static_gas(GAS_CB).on_hire(from, snapshot.generation))
    }

    pub fn pull_appeals(&mut self, from: u32) -> Promise {
        let snapshot = &mut self.snapshots[APPEAL_SOURCE];
        if from == 0 { snapshot.start(); }
        require!(snapshot.accepts(snapshot.generation, from), "pull pages in order");
        Promise::new(appeals_id()).function_call(
            "get_receipts",
            json!({ "from": from, "limit": 50 }).to_string().into_bytes(),
            NearToken::from_yoctonear(0),
            GAS_VIEW,
        ).then(Self::ext(env::current_account_id()).with_static_gas(GAS_CB).on_appeals(from, snapshot.generation))
    }

    pub fn begin_disputes(&mut self) {
        self.snapshots[JURY_SOURCE].start();
    }

    /// Reads one appeals dispute. Ids must be pulled from 0 upward after `begin_disputes`.
    pub fn pull_dispute(&mut self, id: u32) -> Promise {
        let snapshot = &self.snapshots[JURY_SOURCE];
        require!(snapshot.accepts(snapshot.generation, id), "pull disputes in order");
        Promise::new(appeals_id()).function_call(
            "get_dispute",
            json!({ "dispute_id": id }).to_string().into_bytes(),
            NearToken::from_yoctonear(0),
            GAS_VIEW,
        ).then(Self::ext(env::current_account_id()).with_static_gas(GAS_CB).on_dispute(id, snapshot.generation))
    }

    /// Records that `agent` could take this budget with this deposit. Panics when the score says no.
    pub fn probe(&mut self, agent: AccountId, budget: U128, deposit: U128) {
        self.gate(&agent, budget.0, deposit.0);
        self.probes += 1;
        env::log_str(&format!("probe ok {agent}"));
    }

    /// Locks the predecessor's deposit when their score allows the budget.
    #[payable]
    pub fn stake(&mut self, budget: U128) {
        let agent = env::predecessor_account_id();
        let deposit = env::attached_deposit().as_yoctonear();
        self.gate(&agent, budget.0, deposit);
        self.stakes.push(Stake { agent: agent.clone(), budget: budget.0, deposit, refunded: false });
        env::log_str(&format!("stake ok {agent} budget {} deposit {deposit}", budget.0));
    }

    pub fn refund(&mut self) -> Promise {
        let agent = env::predecessor_account_id();
        let mut found = None;
        for i in (0..self.stakes.len()).rev() {
            let s = self.stakes.get(i).unwrap();
            if s.agent == agent && !s.refunded { found = Some(i); break; }
        }
        let idx = found.unwrap_or_else(|| env::panic_str("no stake"));
        let amount = self.stakes.get(idx).unwrap().deposit;
        self.stakes.get_mut(idx).unwrap().refunded = true;
        Promise::new(agent).transfer(NearToken::from_yoctonear(amount)).then(
            Self::ext(env::current_account_id()).with_static_gas(Gas::from_tgas(15)).on_refund(idx),
        )
    }

    #[private]
    pub fn on_hire(&mut self, from: u32, generation: u64, #[callback_result] rows: Result<Vec<InReceipt>, PromiseError>) {
        self.on_receipts(HIRE_SOURCE, generation, from, rows);
    }

    #[private]
    pub fn on_appeals(&mut self, from: u32, generation: u64, #[callback_result] rows: Result<Vec<InReceipt>, PromiseError>) {
        self.on_receipts(APPEAL_SOURCE, generation, from, rows);
    }

    #[private]
    pub fn on_dispute(&mut self, id: u32, generation: u64, #[callback_result] row: Result<Option<InDispute>, PromiseError>) {
        if !self.snapshots[JURY_SOURCE].accepts(generation, id) { return; }
        match row {
            Ok(Some(d)) => {
                let t = self.staged_score(JURY_SOURCE, &d.worker);
                if d.status == "paid" { t.jury_wins += 1; t.earned += d.price.0; }
                if d.status == "refunded" { t.jury_losses += 1; }
                self.snapshots[JURY_SOURCE].next += 1;
            }
            Ok(None) => self.snapshots[JURY_SOURCE].finish(),
            Err(_) => env::log_str("pull dispute failed"),
        }
    }

    #[private]
    pub fn on_refund(&mut self, idx: u32, #[callback_result] transfer: Result<(), PromiseError>) {
        if transfer.is_err() {
            if let Some(s) = self.stakes.get_mut(idx) { s.refunded = false; }
            env::log_str("refund failed");
        } else {
            env::log_str("refund sent");
        }
    }

    pub fn get_config(&self) -> Value {
        json!({
            "contract": env::current_account_id(),
            "hire": HIRE,
            "appeals": APPEALS,
            "agents": self.agents.len(),
            "disputes": self.snapshots[JURY_SOURCE].count,
            "stakes": self.stakes.len(),
            "probes": self.probes,
            "hire_next": self.snapshots[HIRE_SOURCE].count,
            "appeals_next": self.snapshots[APPEAL_SOURCE].count,
            "hire_height": self.snapshots[HIRE_SOURCE].height,
            "appeals_height": self.snapshots[APPEAL_SOURCE].height,
            "formula": {
                "pass": PASS_W, "fail": FAIL_W, "jury_win": WIN_W, "jury_loss": LOSS_W,
                "base_budget": U128(BASE_BUDGET), "step_budget": U128(STEP_BUDGET), "neg_budget": U128(NEG_BUDGET),
                "deposit_at_zero": U128(DEPOSIT_ZERO), "deposit_step": U128(DEPOSIT_STEP), "deposit_floor": U128(DEPOSIT_FLOOR),
            },
        })
    }

    pub fn get_agents(&self) -> Vec<Value> {
        (0..self.agents.len()).map(|i| self.agent_json(&self.agents[i])).collect()
    }

    pub fn get_stakes(&self) -> Vec<Value> {
        self.stakes.iter().map(|s| json!({
            "agent": s.agent, "budget": U128(s.budget), "deposit": U128(s.deposit), "refunded": s.refunded,
        })).collect()
    }

    pub fn get_limits(&self, agent: AccountId) -> Value {
        self.agent_json(&agent)
    }
}

impl Contract {
    fn on_receipts(&mut self, source: usize, generation: u64, from: u32, rows: Result<Vec<InReceipt>, PromiseError>) {
        if !self.snapshots[source].accepts(generation, from) { return; }
        let Ok(rows) = rows else { return };
        let count = rows.len() as u32;
        require!(count <= 50, "invalid page");
        for r in rows {
            let t = self.staged_score(source, &r.seller);
            if r.pass { t.passes += 1; } else { t.fails += 1; }
            if r.pass && r.payout == "sent" { t.earned += r.price.0; }
        }
        self.snapshots[source].next += count;
        if count < 50 { self.snapshots[source].finish(); }
    }

    fn staged_score(&mut self, source: usize, agent: &AccountId) -> &mut Totals {
        let index = *self.index.entry(agent.clone()).or_insert_with(|| {
            let index = self.agents.len();
            self.agents.push(agent.clone());
            index
        });
        let s = &self.snapshots[source];
        let entry = self.scores.entry((source as u8, !s.slot, index)).or_default();
        if entry.0 != s.generation { *entry = (s.generation, Totals::default()); }
        &mut entry.1
    }

    fn totals(&self, agent: &AccountId) -> Totals {
        let mut sum = Totals::default();
        if let Some(index) = self.index.get(agent) {
            for (source, snapshot) in self.snapshots.iter().enumerate() {
                if let Some((generation, t)) = self.scores.get(&(source as u8, snapshot.slot, *index)) {
                    if *generation != snapshot.published { continue; }
                    sum.passes += t.passes;
                    sum.fails += t.fails;
                    sum.jury_wins += t.jury_wins;
                    sum.jury_losses += t.jury_losses;
                    sum.earned += t.earned;
                }
            }
        }
        sum
    }

    fn gate(&self, agent: &AccountId, budget: u128, deposit: u128) {
        require!(budget > 0, "budget must be above zero");
        let t = self.totals(agent);
        let score = score_of(&t);
        let (max_budget, min_deposit) = limits_from_score(score);
        env::log_str(&format!("gate {agent} score {score} max {max_budget} min {min_deposit} budget {budget} deposit {deposit}"));
        require!(budget <= max_budget, "score too low for this budget");
        require!(deposit >= min_deposit, "deposit too small for this score");
    }

    fn agent_json(&self, agent: &AccountId) -> Value {
        let t = self.totals(agent);
        let score = score_of(&t);
        let (max_budget, min_deposit) = limits_from_score(score);
        json!({
            "agent": agent,
            "passes": t.passes,
            "fails": t.fails,
            "jury_wins": t.jury_wins,
            "jury_losses": t.jury_losses,
            "earned": U128(t.earned),
            "score": score,
            "max_budget": U128(max_budget),
            "min_deposit": U128(min_deposit),
        })
    }
}

#[cfg(test)]
mod tests;
