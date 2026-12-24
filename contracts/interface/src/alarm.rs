use soroban_sdk::{contractclient, contracterror, contracttype, Address, Env, Vec};

/// The most reporters one `level` call may combine.
pub const MAX_REPORTERS: u32 = 5;

/// Why a strike was recorded.
#[contracttype]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reason {
    NothingDelivered,
    InvalidDelivery,
}

/// What one reporter knows about one seller. Everything except `delivered` describes live strikes.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Stats {
    pub delivered: u32,
    /// Includes `overflow`.
    pub live_strikes: u32,
    /// Counted from strikes with stored details, so not from `overflow`.
    pub distinct_buyers: u32,
    /// 0 when there is no live strike.
    pub last_strike_at: u64,
    /// Live strikes beyond the number we keep details for. They cannot be cured.
    pub overflow: u32,
}

/// How a guard turns facts into a level.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LevelPolicy {
    pub established_after: u32,
    pub max_strikes: u32,
    pub min_buyers: u32,
    pub red_rate_bps: u32,
}

impl Default for LevelPolicy {
    fn default() -> Self {
        Self {
            established_after: 5,
            max_strikes: 3,
            min_buyers: 2,
            red_rate_bps: 1000,
        }
    }
}

#[contracttype]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Level {
    New,
    Green,
    Amber,
    Red,
}

#[contracterror]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum AlarmError {
    TooManyReporters = 1,
    BadStrikeTtl = 2,
}

#[contractclient(name = "AlarmClient")]
pub trait AlarmInterface {
    fn record_delivery(env: Env, reporter: Address, seller: Address, order_id: u64);
    fn record_strike(
        env: Env,
        reporter: Address,
        seller: Address,
        buyer: Address,
        order_id: u64,
        reason: Reason,
    );
    fn record_cure(env: Env, reporter: Address, seller: Address, order_id: u64);
    fn stats(env: Env, reporter: Address, seller: Address) -> Stats;
    fn level(
        env: Env,
        reporters: Vec<Address>,
        seller: Address,
        policy: LevelPolicy,
    ) -> Result<Level, AlarmError>;
}
