#![no_std]
//! Shared memory of deliveries and strikes.
//!
//! There is no admin. Anyone may report, but every fact is stored under the reporter that signed
//! for it, and readers choose which reporters they trust. A fake reporter therefore only affects
//! readers that chose to trust it.

use headsup_interface::{
    alarm::{AlarmError, AlarmInterface, Level, LevelPolicy, Reason, Stats, MAX_REPORTERS},
    ledgers_to_keep,
};
use soroban_sdk::{
    contract, contractevent, contractimpl, contracttype, panic_with_error, Address, Env, Map, Vec,
};

/// Strikes stored with full details. Live strikes beyond this are only counted.
pub const MAX_DETAILED_STRIKES: u32 = 20;
/// Keeps the cost of a strike record bounded, and its storage life far below the network's limit.
pub const MAX_STRIKE_TTL_SECS: u64 = 30 * 24 * 60 * 60;

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Strike {
    pub order_id: u64,
    pub buyer: Address,
    pub at: u64,
    pub reason: Reason,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Record {
    pub delivered: u32,
    pub strikes: Vec<Strike>,
    /// Strikes that arrived while `strikes` was full of live ones.
    pub overflow: u32,
    /// When the latest of those arrived.
    pub overflow_at: u64,
}

#[contracttype]
enum DataKey {
    StrikeTtl,
    /// (reporter, seller)
    Record(Address, Address),
}

#[contractevent]
pub struct DeliveryRecorded {
    #[topic]
    pub reporter: Address,
    #[topic]
    pub seller: Address,
    pub order_id: u64,
}

#[contractevent]
pub struct StrikeRecorded {
    #[topic]
    pub reporter: Address,
    #[topic]
    pub seller: Address,
    pub buyer: Address,
    pub order_id: u64,
    pub reason: Reason,
}

#[contractevent]
pub struct StrikeCured {
    #[topic]
    pub reporter: Address,
    #[topic]
    pub seller: Address,
    pub order_id: u64,
}

#[contract]
pub struct Alarm;

#[contractimpl]
impl Alarm {
    pub fn __constructor(env: Env, strike_ttl_secs: u64) {
        if strike_ttl_secs == 0 || strike_ttl_secs > MAX_STRIKE_TTL_SECS {
            panic_with_error!(&env, AlarmError::BadStrikeTtl);
        }
        env.storage()
            .instance()
            .set(&DataKey::StrikeTtl, &strike_ttl_secs);
    }
}

#[contractimpl]
impl AlarmInterface for Alarm {
    fn record_delivery(env: Env, reporter: Address, seller: Address, order_id: u64) {
        reporter.require_auth();
        let mut record = load(&env, &reporter, &seller);
        record.delivered = record.delivered.saturating_add(1);
        save(&env, &reporter, &seller, &record);
        DeliveryRecorded {
            reporter,
            seller,
            order_id,
        }
        .publish(&env);
    }

    fn record_strike(
        env: Env,
        reporter: Address,
        seller: Address,
        buyer: Address,
        order_id: u64,
        reason: Reason,
    ) {
        reporter.require_auth();
        let mut record = load(&env, &reporter, &seller);
        if record.strikes.iter().any(|s| s.order_id == order_id) {
            return;
        }
        // `load` already dropped expired strikes, so everything left here is live. A live strike is
        // never pushed out: a seller could otherwise bury real victims under failed orders placed
        // with itself, then cure those.
        let now = env.ledger().timestamp();
        if record.strikes.len() < MAX_DETAILED_STRIKES {
            record.strikes.push_back(Strike {
                order_id,
                buyer: buyer.clone(),
                at: now,
                reason,
            });
        } else {
            record.overflow = record.overflow.saturating_add(1);
            record.overflow_at = now;
        }
        save(&env, &reporter, &seller, &record);
        keep_for_new_strike(&env, &reporter, &seller);
        StrikeRecorded {
            reporter,
            seller,
            buyer,
            order_id,
            reason,
        }
        .publish(&env);
    }

    fn record_cure(env: Env, reporter: Address, seller: Address, order_id: u64) {
        reporter.require_auth();
        let mut record = load(&env, &reporter, &seller);
        let Some(index) = record.strikes.iter().position(|s| s.order_id == order_id) else {
            return;
        };
        record.strikes.remove(index as u32);
        save(&env, &reporter, &seller, &record);
        StrikeCured {
            reporter,
            seller,
            order_id,
        }
        .publish(&env);
    }

    fn stats(env: Env, reporter: Address, seller: Address) -> Stats {
        let mut totals = Totals::new(&env);
        totals.add(&load(&env, &reporter, &seller));
        totals.stats()
    }

    fn level(
        env: Env,
        reporters: Vec<Address>,
        seller: Address,
        policy: LevelPolicy,
    ) -> Result<Level, AlarmError> {
        if reporters.len() > MAX_REPORTERS {
            return Err(AlarmError::TooManyReporters);
        }
        let mut totals = Totals::new(&env);
        let mut seen: Map<Address, ()> = Map::new(&env);
        for reporter in reporters.iter() {
            if seen.contains_key(reporter.clone()) {
                continue;
            }
            totals.add(&load(&env, &reporter, &seller));
            seen.set(reporter, ());
        }
        Ok(level_of(&totals.stats(), &policy))
    }
}

/// Facts added up over one or more reporters.
struct Totals {
    delivered: u32,
    live_strikes: u32,
    overflow: u32,
    last_strike_at: u64,
    buyers: Map<Address, ()>,
}

impl Totals {
    fn new(env: &Env) -> Self {
        Self {
            delivered: 0,
            live_strikes: 0,
            overflow: 0,
            last_strike_at: 0,
            buyers: Map::new(env),
        }
    }

    fn add(&mut self, record: &Record) {
        self.delivered = self.delivered.saturating_add(record.delivered);
        self.overflow = self.overflow.saturating_add(record.overflow);
        self.live_strikes = self
            .live_strikes
            .saturating_add(record.strikes.len())
            .saturating_add(record.overflow);
        self.last_strike_at = self.last_strike_at.max(record.overflow_at);
        for strike in record.strikes.iter() {
            self.last_strike_at = self.last_strike_at.max(strike.at);
            self.buyers.set(strike.buyer, ());
        }
    }

    fn stats(&self) -> Stats {
        Stats {
            delivered: self.delivered,
            live_strikes: self.live_strikes,
            distinct_buyers: self.buyers.len(),
            last_strike_at: self.last_strike_at,
            overflow: self.overflow,
        }
    }
}

fn level_of(stats: &Stats, policy: &LevelPolicy) -> Level {
    let established = stats.delivered >= policy.established_after;
    if stats.live_strikes == 0 {
        return if established {
            Level::Green
        } else {
            Level::New
        };
    }
    if !established {
        return Level::Red;
    }
    let live = u64::from(stats.live_strikes);
    let orders = u64::from(stats.delivered) + live;
    let enough_strikes = stats.live_strikes >= policy.max_strikes;
    // We do not know who the overflow buyers were. Assuming they are the same few would let a
    // seller fill the detailed list with its own buyer and hide everyone else.
    let enough_buyers = stats.distinct_buyers >= policy.min_buyers || stats.overflow > 0;
    let rate_too_high = live * 10_000 >= u64::from(policy.red_rate_bps) * orders;
    if enough_strikes && enough_buyers && rate_too_high {
        Level::Red
    } else {
        Level::Amber
    }
}

/// Reads a record with everything that has expired already removed.
fn load(env: &Env, reporter: &Address, seller: &Address) -> Record {
    let key = DataKey::Record(reporter.clone(), seller.clone());
    let mut record: Record = env.storage().persistent().get(&key).unwrap_or(Record {
        delivered: 0,
        strikes: Vec::new(env),
        overflow: 0,
        overflow_at: 0,
    });
    let ttl = strike_ttl(env);
    let now = env.ledger().timestamp();
    let is_live = |at: u64| now < at.saturating_add(ttl);

    let mut live = Vec::new(env);
    for strike in record.strikes.iter().filter(|s| is_live(s.at)) {
        live.push_back(strike);
    }
    record.strikes = live;
    if !is_live(record.overflow_at) {
        record.overflow = 0;
        record.overflow_at = 0;
    }
    record
}

fn save(env: &Env, reporter: &Address, seller: &Address, record: &Record) {
    let key = DataKey::Record(reporter.clone(), seller.clone());
    env.storage().persistent().set(&key, record);
}

/// Pays for the record to outlive the strike just added. Only a new strike needs this: older ones
/// paid for themselves, and an entry's life never gets shorter.
///
/// The contract itself is not extended here. That would charge whoever happened to call for the
/// contract's code. The deployer or a keeper does it.
fn keep_for_new_strike(env: &Env, reporter: &Address, seller: &Address) {
    let key = DataKey::Record(reporter.clone(), seller.clone());
    let ledgers = ledgers_to_keep(strike_ttl(env));
    env.storage()
        .persistent()
        .extend_ttl(&key, ledgers, ledgers);
}

fn strike_ttl(env: &Env) -> u64 {
    env.storage().instance().get(&DataKey::StrikeTtl).unwrap()
}

#[cfg(test)]
mod test;
