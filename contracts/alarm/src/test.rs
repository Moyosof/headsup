extern crate std;

use super::*;
use soroban_sdk::{
    testutils::{
        storage::{Instance as _, Persistent as _},
        Address as _, Ledger as _, MockAuth, MockAuthInvoke,
    },
    IntoVal, Val,
};

const TTL: u64 = 1_000;
const START: u64 = 50_000;

/// One alarm, one trusted reporter and one seller. Every write is signed by exactly the reporter
/// for exactly that call.
struct World {
    env: Env,
    alarm: Address,
    reporter: Address,
    seller: Address,
    next_order: core::cell::Cell<u64>,
}

impl World {
    fn new() -> Self {
        let env = Env::default();
        env.ledger().set_timestamp(START);
        let alarm = env.register(Alarm, (TTL,));
        Self {
            reporter: Address::generate(&env),
            seller: Address::generate(&env),
            alarm,
            env,
            next_order: core::cell::Cell::new(1),
        }
    }

    fn client(&self) -> AlarmClient<'_> {
        AlarmClient::new(&self.env, &self.alarm)
    }

    /// The alarm, with `signer` having signed only this one call.
    fn signed(&self, signer: &Address, fn_name: &'static str, args: Vec<Val>) -> AlarmClient<'_> {
        self.env.mock_auths(&[MockAuth {
            address: signer,
            invoke: &MockAuthInvoke {
                contract: &self.alarm,
                fn_name,
                args,
                sub_invokes: &[],
            },
        }]);
        self.client()
    }

    fn order(&self) -> u64 {
        let id = self.next_order.get();
        self.next_order.set(id + 1);
        id
    }

    fn deliver_as(&self, reporter: &Address, times: u32) {
        for _ in 0..times {
            let id = self.order();
            let args = (reporter, &self.seller, id).into_val(&self.env);
            self.signed(reporter, "record_delivery", args)
                .record_delivery(reporter, &self.seller, &id);
        }
    }

    fn strike_as(&self, reporter: &Address, buyer: &Address, id: u64) {
        let reason = Reason::NothingDelivered;
        let args = (reporter, &self.seller, buyer, id, reason).into_val(&self.env);
        self.signed(reporter, "record_strike", args).record_strike(
            reporter,
            &self.seller,
            buyer,
            &id,
            &reason,
        );
    }

    fn cure_as(&self, reporter: &Address, id: u64) {
        let args = (reporter, &self.seller, id).into_val(&self.env);
        self.signed(reporter, "record_cure", args)
            .record_cure(reporter, &self.seller, &id);
    }

    fn deliver(&self, times: u32) {
        self.deliver_as(&self.reporter, times);
    }

    fn strike(&self, buyer: &Address) -> u64 {
        let id = self.order();
        self.strike_as(&self.reporter, buyer, id);
        id
    }

    /// `n` strikes shared between two buyers.
    fn strikes(&self, n: u32) {
        let buyers = [self.someone(), self.someone()];
        for i in 0..n {
            self.strike(&buyers[(i % 2) as usize]);
        }
    }

    fn someone(&self) -> Address {
        Address::generate(&self.env)
    }

    fn stats(&self) -> Stats {
        self.client().stats(&self.reporter, &self.seller)
    }

    fn level(&self) -> Level {
        self.level_for(&[&self.reporter])
    }

    /// Uses the graded policy, because the strict default never reaches Green or Amber.
    fn level_for(&self, reporters: &[&Address]) -> Level {
        self.client().level(
            &self.reporters(reporters),
            &self.seller,
            &LevelPolicy::graded(),
        )
    }

    fn default_level(&self) -> Level {
        let reporters = self.reporters(&[&self.reporter]);
        self.client()
            .level(&reporters, &self.seller, &LevelPolicy::default())
    }

    fn reporters(&self, reporters: &[&Address]) -> Vec<Address> {
        let mut list = Vec::new(&self.env);
        for reporter in reporters {
            list.push_back((*reporter).clone());
        }
        list
    }

    fn at(&self, timestamp: u64) {
        self.env.ledger().set_timestamp(timestamp);
    }
}

// ---- The level table, no live strikes ----

#[test]
fn unknown_seller_is_new() {
    let w = World::new();
    assert_eq!(w.level(), Level::New);
    assert_eq!(
        w.stats(),
        Stats {
            delivered: 0,
            live_strikes: 0,
            distinct_buyers: 0,
            last_strike_at: 0,
            overflow: 0
        }
    );
}

#[test]
fn seller_turns_green_at_exactly_five_deliveries() {
    let w = World::new();
    w.deliver(4);
    assert_eq!(w.level(), Level::New);
    w.deliver(1);
    assert_eq!(w.level(), Level::Green);
}

// ---- The level table, new seller with a strike ----

#[test]
fn new_seller_with_one_strike_is_red() {
    let w = World::new();
    w.strike(&w.someone());
    assert_eq!(w.level(), Level::Red);
}

#[test]
fn one_strike_is_red_at_four_deliveries_and_amber_at_five() {
    let w = World::new();
    w.strike(&w.someone());
    w.deliver(4);
    assert_eq!(w.level(), Level::Red);
    w.deliver(1);
    assert_eq!(w.level(), Level::Amber);
}

// ---- The level table, established seller with strikes ----

#[test]
fn established_seller_with_one_strike_is_amber() {
    let w = World::new();
    w.deliver(5);
    w.strike(&w.someone());
    assert_eq!(w.level(), Level::Amber);
}

#[test]
fn established_seller_is_amber_at_two_strikes_and_red_at_three() {
    let w = World::new();
    w.deliver(5);
    w.strike(&w.someone());
    w.strike(&w.someone());
    assert_eq!(w.level(), Level::Amber);
    w.strike(&w.someone());
    assert_eq!(w.level(), Level::Red);
}

#[test]
fn one_buyer_alone_cannot_turn_an_established_seller_red() {
    let w = World::new();
    w.deliver(5);
    let buyer = w.someone();
    for _ in 0..10 {
        w.strike(&buyer);
    }
    assert_eq!(w.stats().distinct_buyers, 1);
    assert_eq!(w.level(), Level::Amber);
    w.strike(&w.someone());
    assert_eq!(w.stats().distinct_buyers, 2);
    assert_eq!(w.level(), Level::Red);
}

#[test]
fn red_starts_at_exactly_ten_percent() {
    let w = World::new();
    w.strikes(3);
    // 3 of 30 is exactly 10%.
    w.deliver(27);
    assert_eq!(w.level(), Level::Red);
    // 3 of 31 is just under.
    w.deliver(1);
    assert_eq!(w.level(), Level::Amber);
}

#[test]
fn by_default_deliveries_earn_nothing_and_any_strike_is_red() {
    let w = World::new();
    assert_eq!(w.default_level(), Level::New);
    w.deliver(30);
    assert_eq!(w.level(), Level::Green);
    assert_eq!(w.default_level(), Level::New);

    let id = w.strike(&w.someone());
    assert_eq!(w.level(), Level::Amber);
    assert_eq!(w.default_level(), Level::Red);

    // Red until cured.
    w.cure_as(&w.reporter, id);
    assert_eq!(w.default_level(), Level::New);

    // Or until expired.
    w.strike(&w.someone());
    w.at(START + TTL - 1);
    assert_eq!(w.default_level(), Level::Red);
    w.at(START + TTL);
    assert_eq!(w.default_level(), Level::New);
}

#[test]
fn by_default_no_realistic_history_is_enough() {
    let stats = |live_strikes| Stats {
        delivered: u32::MAX - 1,
        live_strikes,
        distinct_buyers: live_strikes,
        last_strike_at: 0,
        overflow: 0,
    };
    let policy = LevelPolicy::default();
    assert_eq!(level_of(&stats(0), &policy), Level::New);
    assert_eq!(level_of(&stats(1), &policy), Level::Red);
}

#[test]
fn level_follows_the_policy_the_reader_passes() {
    let w = World::new();
    w.deliver(5);
    w.strike(&w.someone());
    let level = |policy: LevelPolicy| {
        w.client()
            .level(&w.reporters(&[&w.reporter]), &w.seller, &policy)
    };
    let base = LevelPolicy::graded();
    assert_eq!(level(base.clone()), Level::Amber);
    // 1 of 6 is 16.7%, so with one strike and one buyer allowed, the rate decides.
    let strict = LevelPolicy {
        max_strikes: 1,
        min_buyers: 1,
        ..base.clone()
    };
    assert_eq!(level(strict.clone()), Level::Red);
    assert_eq!(
        level(LevelPolicy {
            red_rate_bps: 1667,
            ..strict
        }),
        Level::Amber
    );
    assert_eq!(
        level(LevelPolicy {
            established_after: 6,
            ..base
        }),
        Level::Red
    );
}

// ---- Expiry ----

#[test]
fn strike_stops_counting_exactly_at_its_expiry() {
    let w = World::new();
    w.strike(&w.someone());
    w.at(START + TTL - 1);
    assert_eq!(w.level(), Level::Red);
    assert_eq!(w.stats().live_strikes, 1);
    assert_eq!(w.stats().last_strike_at, START);
    w.at(START + TTL);
    assert_eq!(w.level(), Level::New);
    assert_eq!(w.stats().live_strikes, 0);
    assert_eq!(w.stats().last_strike_at, 0);
}

#[test]
fn each_strike_expires_on_its_own_clock() {
    let w = World::new();
    w.deliver(5);
    w.strike(&w.someone());
    w.at(START + 10);
    w.strikes(2);
    assert_eq!(w.level(), Level::Red);
    w.at(START + TTL);
    assert_eq!(w.stats().live_strikes, 2);
    assert_eq!(w.level(), Level::Amber);
    w.at(START + TTL + 10);
    assert_eq!(w.level(), Level::Green);
}

// ---- Cure ----

#[test]
fn cure_removes_only_its_own_strike() {
    let w = World::new();
    let (buyer_1, buyer_2) = (w.someone(), w.someone());
    let first = w.strike(&buyer_1);
    let second = w.strike(&buyer_2);
    w.cure_as(&w.reporter, first);
    let left = w
        .env
        .as_contract(&w.alarm, || load(&w.env, &w.reporter, &w.seller).strikes);
    assert_eq!(left.len(), 1);
    assert_eq!(left.get(0).unwrap().order_id, second);
    assert_eq!(left.get(0).unwrap().buyer, buyer_2);
    assert_eq!(w.level(), Level::Red);
    w.cure_as(&w.reporter, second);
    assert_eq!(w.level(), Level::New);
    assert_eq!(w.stats().delivered, 0);
}

#[test]
fn curing_an_unknown_order_changes_nothing() {
    let w = World::new();
    w.strike(&w.someone());
    let before = w.stats();
    w.cure_as(&w.reporter, 999);
    assert_eq!(w.stats(), before);
}

#[test]
fn the_same_order_cannot_be_struck_twice() {
    let w = World::new();
    let buyer = w.someone();
    w.strike_as(&w.reporter, &buyer, 7);
    w.strike_as(&w.reporter, &buyer, 7);
    assert_eq!(w.stats().live_strikes, 1);
}

// ---- The 20-strike limit ----

#[test]
fn strikes_past_twenty_are_counted_as_overflow() {
    let w = World::new();
    w.strikes(20);
    assert_eq!((w.stats().live_strikes, w.stats().overflow), (20, 0));
    w.strikes(1);
    assert_eq!((w.stats().live_strikes, w.stats().overflow), (21, 1));
    let kept = w.env.as_contract(&w.alarm, || {
        load(&w.env, &w.reporter, &w.seller).strikes.len()
    });
    assert_eq!(kept, 20);
}

#[test]
fn real_strikes_cannot_be_buried_under_self_made_ones() {
    let w = World::new();
    w.strike(&w.someone());
    let own_buyer = w.someone();
    let own_orders: std::vec::Vec<u64> = (0..20).map(|_| w.strike(&own_buyer)).collect();
    for id in own_orders {
        w.cure_as(&w.reporter, id);
    }
    // The real victim's strike and the one that overflowed are both still there.
    assert_eq!(w.stats().live_strikes, 2);
    assert_eq!(w.level(), Level::Red);
}

#[test]
fn overflow_counts_as_more_than_one_buyer() {
    let w = World::new();
    w.deliver(5);
    let own_buyer = w.someone();
    for _ in 0..20 {
        w.strike(&own_buyer);
    }
    assert_eq!(w.level(), Level::Amber);
    w.strike(&w.someone());
    assert_eq!(w.stats().distinct_buyers, 1);
    assert_eq!(w.level(), Level::Red);
}

#[test]
fn a_busy_seller_can_still_turn_red() {
    let w = World::new();
    w.deliver(190);
    w.strikes(20);
    // 20 of 210 is under 10%.
    assert_eq!(w.level(), Level::Amber);
    w.strikes(1);
    assert_eq!(w.level(), Level::Amber);
    // 22 of 212 is over.
    w.strikes(1);
    assert_eq!(w.level(), Level::Red);
}

#[test]
fn overflow_expires_one_ttl_after_its_latest_strike() {
    let w = World::new();
    w.strikes(20);
    w.at(START + 10);
    w.strikes(1);
    w.at(START + 20);
    w.strikes(1);
    w.at(START + TTL + 19);
    assert_eq!((w.stats().live_strikes, w.stats().overflow), (2, 2));
    assert_eq!(w.stats().last_strike_at, START + 20);
    w.at(START + TTL + 20);
    assert_eq!((w.stats().live_strikes, w.stats().overflow), (0, 0));
    // A new strike starts from a clean list, with no stale overflow.
    w.strikes(1);
    assert_eq!((w.stats().live_strikes, w.stats().overflow), (1, 0));
}

// ---- Several reporters ----

#[test]
fn reporters_are_added_together() {
    let w = World::new();
    let other = w.someone();
    w.deliver(3);
    w.deliver_as(&other, 2);
    assert_eq!(w.level(), Level::New);
    assert_eq!(w.level_for(&[&w.reporter, &other]), Level::Green);

    let (buyer_1, buyer_2) = (w.someone(), w.someone());
    w.strike(&buyer_1);
    w.strike(&buyer_1);
    w.strike_as(&other, &buyer_1, 1);
    // Three strikes from two reporters, but the same buyer in both.
    assert_eq!(w.level_for(&[&w.reporter, &other]), Level::Amber);
    w.strike_as(&other, &buyer_2, 2);
    assert_eq!(w.level_for(&[&w.reporter, &other]), Level::Red);
}

#[test]
fn duplicate_reporters_are_ignored() {
    let w = World::new();
    w.deliver(3);
    let r = &w.reporter;
    assert_eq!(w.level_for(&[r, r, r, r, r]), Level::New);
    w.deliver(2);
    w.strike(&w.someone());
    w.strike(&w.someone());
    assert_eq!(w.level_for(&[r, r, r]), Level::Amber);
}

#[test]
fn a_reporter_nobody_trusts_has_no_effect() {
    let w = World::new();
    let stranger = w.someone();
    w.strike_as(&stranger, &w.someone(), 1);
    assert_eq!(w.level(), Level::New);
    assert_eq!(w.level_for(&[&stranger]), Level::Red);
    assert_eq!(w.level_for(&[]), Level::New);
}

#[test]
fn five_reporters_are_allowed_and_six_are_rejected() {
    let w = World::new();
    let r = &w.reporter;
    let others: std::vec::Vec<Address> = (0..5).map(|_| w.someone()).collect();
    let five: std::vec::Vec<&Address> = others.iter().collect();
    assert_eq!(w.level_for(&five), Level::New);
    let mut six = five.clone();
    six.push(r);
    for list in [w.reporters(&six), w.reporters(&[r; 6])] {
        assert_eq!(
            w.client()
                .try_level(&list, &w.seller, &LevelPolicy::default()),
            Err(Ok(AlarmError::TooManyReporters))
        );
    }
}

// ---- Who may write ----

#[test]
fn an_outsider_cannot_write_under_another_reporters_address() {
    let w = World::new();
    let buyer = w.someone();
    let id = w.strike(&buyer);
    let before = w.stats();
    let outsider = w.someone();
    let (r, s) = (&w.reporter, &w.seller);
    let reason = Reason::NothingDelivered;

    let args = (r, s, 50u64).into_val(&w.env);
    let c = w.signed(&outsider, "record_delivery", args);
    assert!(c.try_record_delivery(r, s, &50).is_err());

    let args = (r, s, &buyer, 51u64, reason).into_val(&w.env);
    let c = w.signed(&outsider, "record_strike", args);
    assert!(c.try_record_strike(r, s, &buyer, &51, &reason).is_err());

    let args = (r, s, id).into_val(&w.env);
    let c = w.signed(&outsider, "record_cure", args);
    assert!(c.try_record_cure(r, s, &id).is_err());

    // The seller cannot clear its own strike either.
    let args = (r, s, id).into_val(&w.env);
    let c = w.signed(s, "record_cure", args);
    assert!(c.try_record_cure(r, s, &id).is_err());

    assert_eq!(w.stats(), before);
}

#[test]
fn unsigned_writes_fail() {
    let w = World::new();
    let buyer = w.someone();
    let id = w.strike(&buyer);
    let before = w.stats();
    w.env.set_auths(&[]);
    let (c, r, s) = (w.client(), &w.reporter, &w.seller);
    assert!(c.try_record_delivery(r, s, &60).is_err());
    assert!(c
        .try_record_strike(r, s, &buyer, &61, &Reason::InvalidDelivery)
        .is_err());
    assert!(c.try_record_cure(r, s, &id).is_err());
    assert_eq!(w.stats(), before);
}

/// Stands in for a contract such as the escrow, or for one pretending to be it.
#[contract]
struct Caller;

#[contractimpl]
impl Caller {
    pub fn strike(env: Env, alarm: Address, reporter: Address, seller: Address, buyer: Address) {
        headsup_interface::alarm::AlarmClient::new(&env, &alarm).record_strike(
            &reporter,
            &seller,
            &buyer,
            &1,
            &Reason::NothingDelivered,
        );
    }

    pub fn cure(env: Env, alarm: Address, reporter: Address, seller: Address) {
        headsup_interface::alarm::AlarmClient::new(&env, &alarm)
            .record_cure(&reporter, &seller, &1);
    }
}

#[test]
fn a_contract_reports_as_itself_and_never_as_another_contract() {
    let w = World::new();
    let real = w.env.register(Caller, ());
    let fake = w.env.register(Caller, ());
    let buyer = w.someone();
    let real_client = CallerClient::new(&w.env, &real);
    let fake_client = CallerClient::new(&w.env, &fake);

    // No signatures anywhere: calling directly is what proves who the reporter is.
    assert!(fake_client
        .try_strike(&w.alarm, &real, &w.seller, &buyer)
        .is_err());
    assert_eq!(w.client().stats(&real, &w.seller).live_strikes, 0);

    real_client.strike(&w.alarm, &real, &w.seller, &buyer);
    assert_eq!(w.client().stats(&real, &w.seller).live_strikes, 1);

    assert!(fake_client.try_cure(&w.alarm, &real, &w.seller).is_err());
    assert_eq!(w.client().stats(&real, &w.seller).live_strikes, 1);

    real_client.cure(&w.alarm, &real, &w.seller);
    assert_eq!(w.client().stats(&real, &w.seller).live_strikes, 0);
}

// ---- Setup and storage ----

#[test]
#[should_panic(expected = "Error(Contract, #2)")]
fn a_zero_strike_ttl_is_rejected() {
    Env::default().register(Alarm, (0u64,));
}

#[test]
#[should_panic(expected = "Error(Contract, #2)")]
fn a_strike_ttl_over_thirty_days_is_rejected() {
    Env::default().register(Alarm, (MAX_STRIKE_TTL_SECS + 1,));
}

impl World {
    fn with_strike_ttl(secs: u64) -> Self {
        let mut w = Self::new();
        w.alarm = w.env.register(Alarm, (secs,));
        w
    }

    /// Ledgers of life left for (the seller's record, the contract itself).
    fn life(&self) -> (u32, u32) {
        let key = DataKey::Record(self.reporter.clone(), self.seller.clone());
        self.env.as_contract(&self.alarm, || {
            let storage = self.env.storage();
            (
                storage.persistent().get_ttl(&key),
                storage.instance().get_ttl(),
            )
        })
    }

    fn pass(&self, secs: u64, ledgers: u32) {
        let ledger = self.env.ledger();
        ledger.set_timestamp(ledger.timestamp() + secs);
        ledger.set_sequence_number(ledger.sequence() + ledgers);
    }
}

#[test]
fn records_are_kept_longer_than_any_strike_can_live() {
    for ttl in [MAX_STRIKE_TTL_SECS, 7 * 24 * 60 * 60] {
        let w = World::with_strike_ttl(ttl);
        w.strike(&w.someone());
        assert!(w.life().0 > (ttl / 5) as u32);
    }
}

#[test]
fn a_strike_is_still_stored_in_its_last_second_even_if_ledgers_speed_up() {
    let week: u64 = 7 * 24 * 60 * 60;
    let w = World::with_strike_ttl(week);
    // An old record that a new strike must keep alive, not just a new one.
    w.deliver(1);
    w.pass(1_000, 300);
    w.strike(&w.someone());

    // Three seconds a ledger, against about five today. The check comes before the wait, because
    // looking at an archived entry in a test restores it.
    let ledgers = (week / 3) as u32;
    assert!(w.life().0 > ledgers, "stored, so nobody has to restore it");
    w.pass(week - 1, ledgers);
    assert_eq!(w.default_level(), Level::Red);
    w.pass(1, 0);
    assert_eq!(w.default_level(), Level::New);
}

#[test]
fn every_new_strike_pays_for_its_own_full_life() {
    let w = World::with_strike_ttl(7 * 24 * 60 * 60);
    w.strike(&w.someone());
    let first = w.life().0;
    w.pass(3 * 24 * 60 * 60, 51_840);
    assert_eq!(w.life().0, first - 51_840);
    w.deliver(1);
    assert_eq!(w.life().0, first - 51_840, "a delivery needs no extra life");
    w.strike(&w.someone());
    assert_eq!(w.life().0, first);
}

/// Archived is not deleted. The network restores the entry for whoever uses it next, so a live
/// strike can never read as a clean history.
#[test]
fn an_archived_strike_comes_back_red_not_clean() {
    let w = World::with_strike_ttl(7 * 24 * 60 * 60);
    w.strike(&w.someone());
    w.pass(60, 2_000_000);
    assert_eq!(w.default_level(), Level::Red);
}

#[test]
fn callers_do_not_pay_to_keep_the_alarm_alive() {
    let w = World::with_strike_ttl(7 * 24 * 60 * 60);
    let before = w
        .env
        .as_contract(&w.alarm, || w.env.storage().instance().get_ttl());
    w.deliver(1);
    let id = w.strike(&w.someone());
    w.cure_as(&w.reporter, id);
    assert_eq!(w.life().1, before);
}

#[test]
fn reports_publish_events() {
    use soroban_sdk::{testutils::Events as _, Event as _};
    let w = World::new();
    let buyer = w.someone();
    let id = w.strike(&buyer);
    let expected = StrikeRecorded {
        reporter: w.reporter.clone(),
        seller: w.seller.clone(),
        buyer,
        order_id: id,
        reason: Reason::NothingDelivered,
    };
    assert_eq!(
        w.env.events().all(),
        std::vec![expected.to_xdr(&w.env, &w.alarm)]
    );
}
