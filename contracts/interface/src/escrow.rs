use soroban_sdk::{
    contractclient, contracterror, contracttype, Address, Bytes, Env, Map, String, Symbol, Vec,
};

/// One value in a delivered record.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Field {
    Int(i128),
    Text(String),
    Blob(Bytes),
}

#[contracttype]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    /// `Int` within `min..=max`.
    Int,
    /// Length in bytes within `min..=max`.
    Text,
    /// Length in bytes within `min..=max`.
    Blob,
    /// `Int` in unix seconds, not in the future and at most `max` seconds old. `min` must be 0.
    Time,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Rule {
    pub name: Symbol,
    pub kind: Kind,
    pub min: i128,
    pub max: i128,
}

/// What the seller delivers: exactly one field for each rule.
pub type Delivery = Map<Symbol, Field>;

#[contracttype]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State {
    /// Funded, waiting for the seller to accept.
    Open,
    /// The seller agreed to the terms and must deliver by `due`.
    Accepted,
    /// A valid record arrived in time. The seller is paid.
    Delivered,
    /// The seller never accepted. The buyer is refunded and there is no strike.
    Lapsed,
    /// Accepted but not delivered in time. The buyer is refunded and the seller has a strike.
    Failed,
    /// Failed, then delivered for free within the cure window.
    Cured,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Order {
    pub buyer: Address,
    pub seller: Address,
    pub token: Address,
    pub amount: i128,
    pub rules: Vec<Rule>,
    pub accept_by: u64,
    pub deliver_within: u64,
    /// 0 until the seller accepts.
    pub due: u64,
    pub state: State,
    pub bad_attempts: u32,
    /// Set when a payout or refund could not be sent. `claim` retries it.
    pub owed_to: Option<Address>,
    /// True when the alarm could not take the strike or delivery. `report` retries it.
    pub unreported: bool,
}

#[contracterror]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum EscrowError {
    NoSuchOrder = 1,
    BadAmount = 2,
    SelfDeal = 3,
    BadRules = 4,
    BadTiming = 5,
    WrongState = 6,
    TooEarly = 7,
    TooLate = 8,
    NothingOwed = 9,
    NothingToReport = 10,
    ShortTransfer = 11,
    AlarmUnavailable = 12,
}

#[contractclient(name = "EscrowClient")]
pub trait EscrowInterface {
    fn open(
        env: Env,
        buyer: Address,
        seller: Address,
        token: Address,
        amount: i128,
        rules: Vec<Rule>,
        accept_within: u64,
        deliver_within: u64,
    ) -> Result<u64, EscrowError>;
    fn accept(env: Env, id: u64) -> Result<(), EscrowError>;
    fn deliver(env: Env, id: u64, record: Delivery) -> Result<bool, EscrowError>;
    fn expire(env: Env, id: u64) -> Result<(), EscrowError>;
    fn cure(env: Env, id: u64, record: Delivery) -> Result<bool, EscrowError>;
    fn claim(env: Env, id: u64) -> Result<(), EscrowError>;
    fn report(env: Env, id: u64) -> Result<(), EscrowError>;
    fn order(env: Env, id: u64) -> Result<Order, EscrowError>;
}
