#![no_std]
//! Holds a payment until the delivery passes rules the seller signed.
//!
//! There is no admin and no upgrade. Money only ever goes to the order's seller, after a valid
//! delivery, or back to its buyer. A failed delivery is reported to the alarm, but a refund never
//! depends on the alarm working.

// `open` takes every term of the order, and the generated clients repeat its signature.
#![allow(clippy::too_many_arguments)]

use headsup_interface::{
    alarm::{AlarmClient, Reason},
    escrow::{Delivery, EscrowError, EscrowInterface, Order, Rule, State},
    ledgers_to_keep,
};
use soroban_sdk::{
    contract, contractevent, contractimpl, contracttype, token::TokenClient, Address, Env, Vec,
};

mod rules;

const HOUR: u64 = 60 * 60;
const DAY: u64 = 24 * HOUR;
const MIN_WINDOW: u64 = 10;
const MAX_ACCEPT_WINDOW: u64 = HOUR;
const MAX_DELIVER_WINDOW: u64 = DAY;
pub const CURE_WINDOW: u64 = DAY;

#[contracttype]
enum DataKey {
    Alarm,
    LastId,
    Order(u64),
}

#[contractevent]
pub struct Opened {
    #[topic]
    pub id: u64,
    #[topic]
    pub buyer: Address,
    #[topic]
    pub seller: Address,
    pub token: Address,
    pub amount: i128,
    pub accept_by: u64,
}

#[contractevent]
pub struct Accepted {
    #[topic]
    pub id: u64,
    pub due: u64,
}

/// Carries the record, so the buyer can read what it paid for.
#[contractevent]
pub struct Delivered {
    #[topic]
    pub id: u64,
    pub record: Delivery,
}

#[contractevent]
pub struct DeliveryRejected {
    #[topic]
    pub id: u64,
    pub bad_attempts: u32,
}

/// The order ended without a delivery. `state` is `Lapsed` or `Failed`.
#[contractevent]
pub struct Expired {
    #[topic]
    pub id: u64,
    pub state: State,
}

#[contractevent]
pub struct Cured {
    #[topic]
    pub id: u64,
    pub record: Delivery,
}

/// The money could not be sent and is waiting for `claim`.
#[contractevent]
pub struct PayoutFailed {
    #[topic]
    pub id: u64,
    pub to: Address,
    pub amount: i128,
}

#[contractevent]
pub struct Claimed {
    #[topic]
    pub id: u64,
    pub to: Address,
    pub amount: i128,
}

/// The alarm did not take the strike or delivery. It is waiting for `report`.
#[contractevent]
pub struct AlarmFailed {
    #[topic]
    pub id: u64,
}

#[contract]
pub struct Escrow;

#[contractimpl]
impl Escrow {
    pub fn __constructor(env: Env, alarm: Address) {
        let storage = env.storage().instance();
        storage.set(&DataKey::Alarm, &alarm);
        // Set here so that the deployer pays for this storage and not the first buyer.
        storage.set(&DataKey::LastId, &0u64);
    }
}

#[contractimpl]
impl EscrowInterface for Escrow {
    fn open(
        env: Env,
        buyer: Address,
        seller: Address,
        token: Address,
        amount: i128,
        rules: Vec<Rule>,
        accept_within: u64,
        deliver_within: u64,
    ) -> Result<u64, EscrowError> {
        buyer.require_auth();
        if amount <= 0 {
            return Err(EscrowError::BadAmount);
        }
        if buyer == seller {
            return Err(EscrowError::SelfDeal);
        }
        rules::check_terms(&rules)?;
        if !(MIN_WINDOW..=MAX_ACCEPT_WINDOW).contains(&accept_within)
            || !(MIN_WINDOW..=MAX_DELIVER_WINDOW).contains(&deliver_within)
        {
            return Err(EscrowError::BadTiming);
        }

        let storage = env.storage().instance();
        let id = storage.get::<_, u64>(&DataKey::LastId).unwrap() + 1;
        storage.set(&DataKey::LastId, &id);
        let accept_by = env.ledger().timestamp() + accept_within;
        let order = Order {
            buyer: buyer.clone(),
            seller: seller.clone(),
            token: token.clone(),
            amount,
            rules,
            accept_by,
            deliver_within,
            due: 0,
            state: State::Open,
            bad_attempts: 0,
            owed_to: None,
            unreported: false,
        };
        save(&env, id, &order);

        // Orders in the same token share one balance, so a token that delivers less than it was
        // asked to would leave other buyers short.
        let me = env.current_contract_address();
        let client = TokenClient::new(&env, &token);
        let before = client.balance(&me);
        client.transfer(&buyer, &me, &amount);
        if client.balance(&me).checked_sub(before) != Some(amount) {
            return Err(EscrowError::ShortTransfer);
        }

        Opened {
            id,
            buyer,
            seller,
            token,
            amount,
            accept_by,
        }
        .publish(&env);
        Ok(id)
    }

    fn accept(env: Env, id: u64) -> Result<(), EscrowError> {
        let mut order = load(&env, id)?;
        order.seller.require_auth();
        expect_state(&order, State::Open)?;
        let now = env.ledger().timestamp();
        if now > order.accept_by {
            return Err(EscrowError::TooLate);
        }
        order.state = State::Accepted;
        order.due = now + order.deliver_within;
        save(&env, id, &order);
        Accepted { id, due: order.due }.publish(&env);
        Ok(())
    }

    fn deliver(env: Env, id: u64, record: Delivery) -> Result<bool, EscrowError> {
        let mut order = load(&env, id)?;
        order.seller.require_auth();
        expect_state(&order, State::Accepted)?;
        let now = env.ledger().timestamp();
        if now > order.due {
            return Err(EscrowError::TooLate);
        }
        if !rules::is_valid(&order.rules, &record, now) {
            // Not an error: an error would undo the count.
            order.bad_attempts = order.bad_attempts.saturating_add(1);
            save(&env, id, &order);
            DeliveryRejected {
                id,
                bad_attempts: order.bad_attempts,
            }
            .publish(&env);
            return Ok(false);
        }
        order.state = State::Delivered;
        Delivered { id, record }.publish(&env);
        let seller = order.seller.clone();
        settle(&env, id, order, seller);
        Ok(true)
    }

    fn expire(env: Env, id: u64) -> Result<(), EscrowError> {
        let mut order = load(&env, id)?;
        let (deadline, outcome) = match order.state {
            State::Open => (order.accept_by, State::Lapsed),
            State::Accepted => (order.due, State::Failed),
            _ => return Err(EscrowError::WrongState),
        };
        if env.ledger().timestamp() <= deadline {
            return Err(EscrowError::TooEarly);
        }
        order.state = outcome;
        Expired { id, state: outcome }.publish(&env);
        let buyer = order.buyer.clone();
        settle(&env, id, order, buyer);
        Ok(())
    }

    fn cure(env: Env, id: u64, record: Delivery) -> Result<bool, EscrowError> {
        let mut order = load(&env, id)?;
        order.seller.require_auth();
        expect_state(&order, State::Failed)?;
        let now = env.ledger().timestamp();
        if now > order.due + CURE_WINDOW {
            return Err(EscrowError::TooLate);
        }
        if !rules::is_valid(&order.rules, &record, now) {
            return Ok(false);
        }
        let strike_was_recorded = !order.unreported;
        order.state = State::Cured;
        order.unreported = false;
        save(&env, id, &order);
        if strike_was_recorded {
            // Not `try_`: if the alarm fails, the seller should be able to try again rather than
            // end up cured with the strike still standing.
            alarm(&env).record_cure(&env.current_contract_address(), &order.seller, &id);
        }
        Cured { id, record }.publish(&env);
        Ok(true)
    }

    fn claim(env: Env, id: u64) -> Result<(), EscrowError> {
        let mut order = load(&env, id)?;
        let to = order.owed_to.take().ok_or(EscrowError::NothingOwed)?;
        save(&env, id, &order);
        // Not `try_`: a failure must undo the line above.
        TokenClient::new(&env, &order.token).transfer(
            &env.current_contract_address(),
            &to,
            &order.amount,
        );
        Claimed {
            id,
            to,
            amount: order.amount,
        }
        .publish(&env);
        Ok(())
    }

    fn report(env: Env, id: u64) -> Result<(), EscrowError> {
        let mut order = load(&env, id)?;
        if !order.unreported {
            return Err(EscrowError::NothingToReport);
        }
        order.unreported = false;
        save(&env, id, &order);
        if !try_report(&env, id, &order) {
            // The error undoes the line above, so it can be tried again.
            return Err(EscrowError::AlarmUnavailable);
        }
        Ok(())
    }

    fn order(env: Env, id: u64) -> Result<Order, EscrowError> {
        load(&env, id)
    }
}

/// Pays `to` and tells the alarm how the order ended. Neither can stop the other, or stop the order
/// from finishing: whatever fails is remembered on the order and can be retried by anyone.
fn settle(env: &Env, id: u64, mut order: Order, to: Address) {
    save(env, id, &order);

    let sent = TokenClient::new(env, &order.token).try_transfer(
        &env.current_contract_address(),
        &to,
        &order.amount,
    );
    // `Ok(Err(_))` means the transfer ran but returned something odd. Treating that as unpaid could
    // pay twice.
    if sent.is_err() {
        PayoutFailed {
            id,
            to: to.clone(),
            amount: order.amount,
        }
        .publish(env);
        order.owed_to = Some(to);
    }

    if order.state != State::Lapsed && !try_report(env, id, &order) {
        AlarmFailed { id }.publish(env);
        order.unreported = true;
    }

    if order.owed_to.is_some() || order.unreported {
        save(env, id, &order);
    }
}

/// Sends the outcome of a finished order to the alarm. Returns false if the alarm did not take it.
fn try_report(env: &Env, id: u64, order: &Order) -> bool {
    let me = env.current_contract_address();
    if order.state == State::Delivered {
        return alarm(env)
            .try_record_delivery(&me, &order.seller, &id)
            .is_ok();
    }
    let reason = if order.bad_attempts > 0 {
        Reason::InvalidDelivery
    } else {
        Reason::NothingDelivered
    };
    alarm(env)
        .try_record_strike(&me, &order.seller, &order.buyer, &id, &reason)
        .is_ok()
}

fn alarm(env: &Env) -> AlarmClient<'_> {
    let address: Address = env.storage().instance().get(&DataKey::Alarm).unwrap();
    AlarmClient::new(env, &address)
}

fn expect_state(order: &Order, state: State) -> Result<(), EscrowError> {
    if order.state == state {
        Ok(())
    } else {
        Err(EscrowError::WrongState)
    }
}

fn load(env: &Env, id: u64) -> Result<Order, EscrowError> {
    env.storage()
        .persistent()
        .get(&DataKey::Order(id))
        .ok_or(EscrowError::NoSuchOrder)
}

/// Saves an order and keeps it until its cure window has closed, plus a margin. On a network whose
/// minimum storage life is already longer, extending it costs nothing.
///
/// The contract itself is not extended here. That would charge whoever happened to call for the
/// contract's code. The deployer or a keeper does it.
fn save(env: &Env, id: u64, order: &Order) {
    let key = DataKey::Order(id);
    let storage = env.storage().persistent();
    storage.set(&key, order);

    let latest_due = if order.state == State::Open {
        order.accept_by + order.deliver_within
    } else {
        order.due
    };
    let needed_until = latest_due + CURE_WINDOW;
    let ledgers = ledgers_to_keep(needed_until.saturating_sub(env.ledger().timestamp()));
    storage.extend_ttl(&key, ledgers, ledgers);
}

#[cfg(test)]
mod test;
