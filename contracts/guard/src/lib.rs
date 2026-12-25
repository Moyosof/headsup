#![no_std]
//! The agent's wallet. It holds the agent's money and checks the shared alarm before every payment.
//!
//! The agent chooses what to buy. The limits belong to the owner, so an agent that has been tricked
//! still cannot spend past them. A refusal is a normal result with an event, not an error, because
//! an error would leave no trace on-chain.

use headsup_interface::{
    alarm::{AlarmClient, Level, LevelPolicy, MAX_REPORTERS},
    escrow::{EscrowClient, Rule},
};
use soroban_sdk::{
    auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation},
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error,
    symbol_short,
    token::TokenClient,
    vec, Address, Env, IntoVal, Vec,
};

const DAY: u64 = 24 * 60 * 60;

/// Spending limits in raw units of the guard's one token.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Caps {
    pub per_order: i128,
    /// Per UTC day. A refund does not give budget back.
    pub per_day: i128,
    pub new_seller: i128,
    pub amber: i128,
    /// 0 turns instant payments off.
    pub instant: i128,
}

#[contracttype]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Why {
    SellerRed,
    OverSellerCap,
    OverOrderCap,
    OverDailyCap,
    NotGreen,
    Paused,
    /// Not the one token this guard may spend.
    WrongToken,
}

#[contracttype]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Decision {
    /// The money is in escrow under this order id.
    Held(u64),
    Paid,
    /// Only from `preview`.
    Allowed,
    Refused(Why),
}

#[contracterror]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum GuardError {
    BadAmount = 1,
    BadCaps = 2,
    BadReporters = 3,
}

#[contracttype]
#[derive(Clone)]
struct Config {
    owner: Address,
    agent: Address,
    alarm: Address,
    escrow: Address,
    /// The only token this guard spends. The caps are in its units. It cannot be changed.
    token: Address,
    reporters: Vec<Address>,
    policy: LevelPolicy,
    caps: Caps,
    paused: bool,
}

#[contracttype]
#[derive(Clone)]
struct Spent {
    day: u64,
    amount: i128,
}

#[contracttype]
enum DataKey {
    Config,
    Spent,
}

#[contractevent]
pub struct Held {
    #[topic]
    pub seller: Address,
    pub token: Address,
    pub amount: i128,
    pub order_id: u64,
}

#[contractevent]
pub struct Paid {
    #[topic]
    pub seller: Address,
    pub token: Address,
    pub amount: i128,
}

/// The on-chain proof that a purchase was stopped.
#[contractevent]
pub struct Refused {
    #[topic]
    pub seller: Address,
    pub token: Address,
    pub amount: i128,
    pub why: Why,
}

#[derive(Clone, Copy, PartialEq)]
enum Payment {
    Escrow,
    Instant,
}

#[contract]
pub struct Guard;

#[contractimpl]
impl Guard {
    #[allow(clippy::too_many_arguments)]
    pub fn __constructor(
        env: Env,
        owner: Address,
        agent: Address,
        alarm: Address,
        escrow: Address,
        token: Address,
        reporters: Vec<Address>,
        policy: LevelPolicy,
        caps: Caps,
    ) {
        let checked = check_reporters(&reporters).and_then(|()| check_caps(&caps));
        if let Err(error) = checked {
            panic_with_error!(&env, error);
        }
        // Set here so that the deployer pays for this storage and not the agent's first purchase.
        env.storage()
            .instance()
            .set(&DataKey::Spent, &Spent { day: 0, amount: 0 });
        save(
            &env,
            &Config {
                owner,
                agent,
                alarm,
                escrow,
                token,
                reporters,
                policy,
                caps,
                paused: false,
            },
        );
    }

    /// Buys through the escrow, or refuses and says why.
    pub fn buy(
        env: Env,
        seller: Address,
        token: Address,
        amount: i128,
        rules: Vec<Rule>,
        accept_within: u64,
        deliver_within: u64,
    ) -> Result<Decision, GuardError> {
        let config = load(&env);
        config.agent.require_auth();
        if let Err(why) = decide(&env, &config, &seller, &token, amount, Payment::Escrow)? {
            return Ok(refuse(&env, seller, token, amount, why));
        }
        spend(&env, amount);

        // The escrow pulls the money, so the transfer is two calls below this one and the guard
        // must approve it here. This allows exactly one transfer of this amount to this escrow.
        let me = env.current_contract_address();
        env.authorize_as_current_contract(vec![
            &env,
            InvokerContractAuthEntry::Contract(SubContractInvocation {
                context: ContractContext {
                    contract: token.clone(),
                    fn_name: symbol_short!("transfer"),
                    args: (&me, &config.escrow, amount).into_val(&env),
                },
                sub_invocations: vec![&env],
            }),
        ]);
        let order_id = EscrowClient::new(&env, &config.escrow).open(
            &me,
            &seller,
            &token,
            &amount,
            &rules,
            &accept_within,
            &deliver_within,
        );
        Held {
            seller,
            token,
            amount,
            order_id,
        }
        .publish(&env);
        Ok(Decision::Held(order_id))
    }

    /// Pays a Green seller directly. Nothing checks the delivery, so nothing can raise a strike.
    pub fn pay_instant(
        env: Env,
        seller: Address,
        token: Address,
        amount: i128,
    ) -> Result<Decision, GuardError> {
        let config = load(&env);
        config.agent.require_auth();
        if let Err(why) = decide(&env, &config, &seller, &token, amount, Payment::Instant)? {
            return Ok(refuse(&env, seller, token, amount, why));
        }
        spend(&env, amount);
        TokenClient::new(&env, &token).transfer(&env.current_contract_address(), &seller, &amount);
        Paid {
            seller,
            token,
            amount,
        }
        .publish(&env);
        Ok(Decision::Paid)
    }

    /// What `buy` would decide right now. Moves nothing.
    pub fn preview(
        env: Env,
        seller: Address,
        token: Address,
        amount: i128,
    ) -> Result<Decision, GuardError> {
        let decision = decide(&env, &load(&env), &seller, &token, amount, Payment::Escrow)?;
        Ok(match decision {
            Ok(()) => Decision::Allowed,
            Err(why) => Decision::Refused(why),
        })
    }

    pub fn set_caps(env: Env, caps: Caps) -> Result<(), GuardError> {
        let mut config = load_as_owner(&env);
        check_caps(&caps)?;
        config.caps = caps;
        save(&env, &config);
        Ok(())
    }

    pub fn set_reporters(env: Env, reporters: Vec<Address>) -> Result<(), GuardError> {
        let mut config = load_as_owner(&env);
        check_reporters(&reporters)?;
        config.reporters = reporters;
        save(&env, &config);
        Ok(())
    }

    pub fn set_agent(env: Env, agent: Address) {
        let mut config = load_as_owner(&env);
        config.agent = agent;
        save(&env, &config);
    }

    pub fn set_paused(env: Env, paused: bool) {
        let mut config = load_as_owner(&env);
        config.paused = paused;
        save(&env, &config);
    }

    /// Sends money back to the owner, and only to the owner. Works while paused, and for any token,
    /// so one sent here by mistake is not stuck.
    pub fn withdraw(env: Env, token: Address, amount: i128) -> Result<(), GuardError> {
        let config = load_as_owner(&env);
        check_amount(amount)?;
        TokenClient::new(&env, &token).transfer(
            &env.current_contract_address(),
            &config.owner,
            &amount,
        );
        Ok(())
    }
}

/// The one place that decides, used by `buy`, `pay_instant` and `preview` so they cannot disagree.
fn decide(
    env: &Env,
    config: &Config,
    seller: &Address,
    token: &Address,
    amount: i128,
    payment: Payment,
) -> Result<Result<(), Why>, GuardError> {
    // A negative amount would pass every cap and add to today's budget.
    check_amount(amount)?;
    if config.paused {
        return Ok(Err(Why::Paused));
    }
    if *token != config.token {
        return Ok(Err(Why::WrongToken));
    }
    // Not `try_`: if the alarm cannot be read, the purchase must fail.
    let level =
        AlarmClient::new(env, &config.alarm).level(&config.reporters, seller, &config.policy);
    Ok(within_limits(env, &config.caps, level, amount, payment))
}

fn within_limits(
    env: &Env,
    caps: &Caps,
    level: Level,
    amount: i128,
    payment: Payment,
) -> Result<(), Why> {
    if level == Level::Red {
        return Err(Why::SellerRed);
    }
    if payment == Payment::Instant && level != Level::Green {
        return Err(Why::NotGreen);
    }
    if amount > caps.per_order {
        return Err(Why::OverOrderCap);
    }
    let seller_cap = match (payment, level) {
        (Payment::Instant, _) => caps.instant,
        (Payment::Escrow, Level::New) => caps.new_seller,
        (Payment::Escrow, Level::Amber) => caps.amber,
        (Payment::Escrow, _) => caps.per_order,
    };
    if amount > seller_cap {
        return Err(Why::OverSellerCap);
    }
    match spent_today(env).checked_add(amount) {
        Some(total) if total <= caps.per_day => Ok(()),
        _ => Err(Why::OverDailyCap),
    }
}

fn refuse(env: &Env, seller: Address, token: Address, amount: i128, why: Why) -> Decision {
    Refused {
        seller,
        token,
        amount,
        why,
    }
    .publish(env);
    Decision::Refused(why)
}

fn today(env: &Env) -> u64 {
    env.ledger().timestamp() / DAY
}

fn spent_today(env: &Env) -> i128 {
    let spent: Spent = env.storage().instance().get(&DataKey::Spent).unwrap();
    if spent.day == today(env) {
        spent.amount
    } else {
        0
    }
}

/// Only called after `decide` has shown that the sum fits today's budget.
fn spend(env: &Env, amount: i128) {
    let spent = Spent {
        day: today(env),
        amount: spent_today(env) + amount,
    };
    env.storage().instance().set(&DataKey::Spent, &spent);
}

fn check_amount(amount: i128) -> Result<(), GuardError> {
    if amount > 0 {
        Ok(())
    } else {
        Err(GuardError::BadAmount)
    }
}

fn check_caps(caps: &Caps) -> Result<(), GuardError> {
    let all = [
        caps.per_order,
        caps.per_day,
        caps.new_seller,
        caps.amber,
        caps.instant,
    ];
    if all.iter().all(|cap| *cap >= 0) {
        Ok(())
    } else {
        Err(GuardError::BadCaps)
    }
}

/// With no reporters no seller would ever be Red. With too many, every purchase would fail.
fn check_reporters(reporters: &Vec<Address>) -> Result<(), GuardError> {
    if reporters.is_empty() || reporters.len() > MAX_REPORTERS {
        Err(GuardError::BadReporters)
    } else {
        Ok(())
    }
}

fn load(env: &Env) -> Config {
    env.storage().instance().get(&DataKey::Config).unwrap()
}

fn load_as_owner(env: &Env) -> Config {
    let config = load(env);
    config.owner.require_auth();
    config
}

/// The guard never extends its own storage life, because the agent would pay for it in the middle of
/// a purchase. The owner or a keeper does it.
fn save(env: &Env, config: &Config) {
    env.storage().instance().set(&DataKey::Config, config);
}

#[cfg(test)]
mod test;
