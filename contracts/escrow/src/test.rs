extern crate std;

use super::*;
use headsup_alarm::Alarm;
use headsup_interface::{
    alarm::{Level, LevelPolicy},
    escrow::{Field, Kind},
};
use soroban_sdk::{
    map, symbol_short,
    testutils::{
        storage::{Instance as _, Persistent as _},
        Address as _, EnvTestConfig, Events as _, IssuerFlags, Ledger as _, MockAuth,
        MockAuthInvoke,
    },
    token::StellarAssetClient,
    vec,
    xdr::ToXdr,
    Bytes, Event as _, IntoVal, Map, String, Symbol, TryFromVal, Val,
};

const START: u64 = 100_000;
const ACCEPT_WITHIN: u64 = 60;
const DELIVER_WITHIN: u64 = 120;
const PRICE: i128 = 100;
const BUYER_FUNDS: i128 = 1_000;
const STRIKE_TTL: u64 = 7 * DAY;

/// A real escrow, a real alarm and a real asset. Every call is signed for exactly that call.
struct World {
    env: Env,
    alarm: Address,
    escrow: Address,
    issuer: Address,
    token: Address,
    buyer: Address,
    seller: Address,
}

impl World {
    fn new() -> Self {
        let env = Env::default();
        let alarm = env.register(Alarm, (STRIKE_TTL,));
        Self::with_alarm(env, alarm)
    }

    fn with_alarm(env: Env, alarm: Address) -> Self {
        env.ledger().set_timestamp(START);
        let escrow = env.register(Escrow, (alarm.clone(),));
        let issuer = Address::generate(&env);
        let asset = env.register_stellar_asset_contract_v2(issuer.clone());
        asset.issuer().set_flag(IssuerFlags::RevocableFlag);
        let w = Self {
            alarm,
            escrow,
            issuer,
            token: asset.address(),
            buyer: Address::generate(&env),
            seller: Address::generate(&env),
            env,
        };
        let args = (&w.buyer, BUYER_FUNDS).into_val(&w.env);
        w.sign(&w.issuer, &w.token, "mint", args);
        StellarAssetClient::new(&w.env, &w.token).mint(&w.buyer, &BUYER_FUNDS);
        w
    }

    /// Makes `signer` the only signature present, valid only for this one call.
    fn sign(&self, signer: &Address, contract: &Address, fn_name: &str, args: Vec<Val>) {
        self.env.mock_auths(&[MockAuth {
            address: signer,
            invoke: &MockAuthInvoke {
                contract,
                fn_name,
                args,
                sub_invokes: &[],
            },
        }]);
    }

    fn client(&self) -> EscrowClient<'_> {
        EscrowClient::new(&self.env, &self.escrow)
    }

    fn rules(&self) -> Vec<Rule> {
        vec![
            &self.env,
            rule("price", Kind::Int, 1, 1_000_000),
            rule("at", Kind::Time, 0, 300),
        ]
    }

    fn good(&self) -> Delivery {
        let now = self.env.ledger().timestamp() as i128;
        map![
            &self.env,
            (symbol_short!("price"), Field::Int(42)),
            (symbol_short!("at"), Field::Int(now))
        ]
    }

    fn junk(&self) -> Delivery {
        map![&self.env, (symbol_short!("price"), Field::Int(0))]
    }

    fn try_open(
        &self,
        amount: i128,
        rules: &Vec<Rule>,
        accept: u64,
        deliver: u64,
    ) -> Result<u64, EscrowError> {
        let (b, s, t) = (&self.buyer, &self.seller, &self.token);
        self.env.mock_auths(&[MockAuth {
            address: b,
            invoke: &MockAuthInvoke {
                contract: &self.escrow,
                fn_name: "open",
                args: (b, s, t, amount, rules, accept, deliver).into_val(&self.env),
                sub_invokes: &[MockAuthInvoke {
                    contract: t,
                    fn_name: "transfer",
                    args: (b, &self.escrow, amount).into_val(&self.env),
                    sub_invokes: &[],
                }],
            },
        }]);
        match self
            .client()
            .try_open(b, s, t, &amount, rules, &accept, &deliver)
        {
            Ok(id) => Ok(id.unwrap()),
            Err(e) => Err(e.unwrap()),
        }
    }

    fn open_with(&self, rules: &Vec<Rule>) -> u64 {
        self.try_open(PRICE, rules, ACCEPT_WITHIN, DELIVER_WITHIN)
            .unwrap()
    }

    fn open(&self) -> u64 {
        self.open_with(&self.rules())
    }

    fn sign_id(&self, signer: &Address, fn_name: &str, id: u64) {
        self.sign(signer, &self.escrow, fn_name, (id,).into_val(&self.env));
    }

    fn sign_record(&self, signer: &Address, fn_name: &str, id: u64, record: &Delivery) {
        let args = (id, record).into_val(&self.env);
        self.sign(signer, &self.escrow, fn_name, args);
    }

    fn accept(&self, id: u64) {
        self.sign_id(&self.seller, "accept", id);
        self.client().accept(&id);
    }

    fn accepted(&self) -> u64 {
        let id = self.open();
        self.accept(id);
        id
    }

    fn deliver(&self, id: u64, record: &Delivery) -> bool {
        self.sign_record(&self.seller, "deliver", id, record);
        self.client().deliver(&id, record)
    }

    fn cure(&self, id: u64, record: &Delivery) -> bool {
        self.sign_record(&self.seller, "cure", id, record);
        self.client().cure(&id, record)
    }

    /// `expire`, `claim` and `report` need no signature from anyone.
    fn unsigned(&self) -> EscrowClient<'_> {
        self.env.set_auths(&[]);
        self.client()
    }

    fn failed(&self) -> u64 {
        let id = self.accepted();
        self.pass(DELIVER_WITHIN + 1);
        self.unsigned().expire(&id);
        id
    }

    fn state(&self, id: u64) -> State {
        self.client().order(&id).state
    }

    fn balance(&self, of: &Address) -> i128 {
        TokenClient::new(&self.env, &self.token).balance(of)
    }

    fn assert_balances(&self, buyer: i128, escrow: i128, seller: i128) {
        assert_eq!(
            (
                self.balance(&self.buyer),
                self.balance(&self.escrow),
                self.balance(&self.seller)
            ),
            (buyer, escrow, seller)
        );
    }

    /// (deliveries, live strikes) reported by this escrow about the seller.
    fn history(&self) -> (u32, u32) {
        let stats = AlarmClient::new(&self.env, &self.alarm).stats(&self.escrow, &self.seller);
        (stats.delivered, stats.live_strikes)
    }

    fn pass(&self, secs: u64) {
        let now = self.env.ledger().timestamp();
        self.env.ledger().set_timestamp(now + secs);
    }

    fn set_authorized(&self, who: &Address, authorized: bool) {
        let args = (who, authorized).into_val(&self.env);
        self.sign(&self.issuer, &self.token, "set_authorized", args);
        StellarAssetClient::new(&self.env, &self.token).set_authorized(who, &authorized);
    }

    fn emitted(&self, event: impl soroban_sdk::Event) -> bool {
        let expected = event.to_xdr(&self.env, &self.escrow);
        self.env.events().all().events().contains(&expected)
    }
}

fn rule(name: &str, kind: Kind, min: i128, max: i128) -> Rule {
    Rule {
        name: Symbol::new(&Env::default(), name),
        kind,
        min,
        max,
    }
}

// ---- Happy path ----

#[test]
fn valid_delivery_pays_the_seller_and_is_recorded() {
    let w = World::new();
    let id = w.open();
    w.assert_balances(900, 100, 0);
    let order = w.client().order(&id);
    assert_eq!(order.state, State::Open);
    assert_eq!(order.accept_by, START + ACCEPT_WITHIN);

    w.pass(5);
    w.accept(id);
    assert_eq!(w.client().order(&id).due, START + 5 + DELIVER_WITHIN);

    let record = w.good();
    assert!(w.deliver(id, &record));
    assert!(w.emitted(Delivered { id, record }));
    assert_eq!(w.state(id), State::Delivered);
    w.assert_balances(900, 0, 100);
    assert_eq!(w.history(), (1, 0));
}

#[test]
fn orders_are_numbered_from_one_and_kept_apart() {
    let w = World::new();
    assert_eq!((w.open(), w.open()), (1, 2));
    w.accept(2);
    assert_eq!((w.state(1), w.state(2)), (State::Open, State::Accepted));
    assert_eq!(w.client().try_order(&3), Err(Ok(EscrowError::NoSuchOrder)));
}

// ---- Rules on records ----

/// Runs one record through a fresh order with one rule.
fn accepts(kind: Kind, min: i128, max: i128, make: impl Fn(&Env) -> Field) -> bool {
    let w = World::new();
    let id = w.open_with(&vec![&w.env, rule("f", kind, min, max)]);
    w.accept(id);
    let record = map![&w.env, (symbol_short!("f"), make(&w.env))];
    w.deliver(id, &record)
}

#[test]
fn int_rule_at_its_limits() {
    for (value, ok) in [(4, false), (5, true), (9, true), (10, false)] {
        assert_eq!(accepts(Kind::Int, 5, 9, |_| Field::Int(value)), ok);
    }
    assert!(accepts(Kind::Int, i128::MIN, i128::MAX, |_| {
        Field::Int(i128::MIN)
    }));
}

#[test]
fn text_rule_at_its_limits() {
    for (value, ok) in [("a", false), ("ab", true), ("abcd", true), ("abcde", false)] {
        assert_eq!(
            accepts(Kind::Text, 2, 4, |e| Field::Text(String::from_str(
                e, value
            ))),
            ok
        );
    }
}

#[test]
fn blob_rule_at_its_limits() {
    for (len, ok) in [(1, false), (2, true), (2048, true), (2049, false)] {
        assert_eq!(
            accepts(Kind::Blob, 2, 2048, |e| {
                Field::Blob(Bytes::from_slice(e, &std::vec![7u8; len]))
            }),
            ok
        );
    }
}

#[test]
fn time_rule_at_its_limits() {
    let now = START as i128;
    for (at, ok) in [
        (now + 1, false),
        (now, true),
        (now - 300, true),
        (now - 301, false),
        (i128::MIN, false),
        (i128::MAX, false),
    ] {
        assert_eq!(accepts(Kind::Time, 0, 300, |_| Field::Int(at)), ok);
    }
}

#[test]
fn missing_extra_and_wrong_type_fields_are_rejected() {
    let w = World::new();
    let id = w.accepted();
    let at = Field::Int(START as i128);
    let (price, at_name) = (symbol_short!("price"), symbol_short!("at"));

    let empty = Map::new(&w.env);
    let missing = map![&w.env, (price.clone(), Field::Int(1))];
    let mut extra = w.good();
    extra.set(symbol_short!("note"), Field::Int(1));
    let renamed = map![
        &w.env,
        (symbol_short!("cost"), Field::Int(1)),
        (at_name.clone(), at.clone())
    ];
    let text = Field::Text(String::from_str(&w.env, "42"));
    let wrong_type = map![&w.env, (price, text), (at_name, at)];

    for (i, record) in [empty, missing, extra, renamed, wrong_type]
        .iter()
        .enumerate()
    {
        assert!(!w.deliver(id, record));
        assert_eq!(w.client().order(&id).bad_attempts, i as u32 + 1);
    }
    w.assert_balances(900, 100, 0);
    assert!(w.deliver(id, &w.good()));
}

#[test]
fn a_value_that_is_not_a_field_is_a_bad_delivery_not_a_crash() {
    let w = World::new();
    let id = w.accepted();
    let raw: Map<Symbol, Val> = map![
        &w.env,
        (symbol_short!("price"), 42i128.into_val(&w.env)),
        (symbol_short!("at"), true.into_val(&w.env))
    ];
    let raw: Val = raw.into_val(&w.env);
    let record = Delivery::try_from_val(&w.env, &raw).unwrap();
    assert!(!w.deliver(id, &record));
    assert_eq!(w.client().order(&id).bad_attempts, 1);
}

// ---- Retry and deadlines ----

#[test]
fn seller_can_retry_after_a_bad_delivery() {
    let w = World::new();
    let id = w.accepted();
    assert!(!w.deliver(id, &w.junk()));
    assert!(w.emitted(DeliveryRejected {
        id,
        bad_attempts: 1
    }));
    w.assert_balances(900, 100, 0);
    assert_eq!(w.history(), (0, 0));
    assert!(w.deliver(id, &w.good()));
    w.assert_balances(900, 0, 100);
    assert_eq!(w.history(), (1, 0));
}

#[test]
fn delivery_works_at_the_deadline_and_not_one_second_later() {
    let w = World::new();
    let on_time = w.accepted();
    let late = w.accepted();
    w.pass(DELIVER_WITHIN);
    assert_eq!(
        w.unsigned().try_expire(&on_time),
        Err(Ok(EscrowError::TooEarly))
    );
    assert!(w.deliver(on_time, &w.good()));
    w.pass(1);
    let record = w.good();
    w.sign_record(&w.seller, "deliver", late, &record);
    assert_eq!(
        w.client().try_deliver(&late, &record),
        Err(Ok(EscrowError::TooLate))
    );
}

#[test]
fn acceptance_works_at_the_deadline_and_not_one_second_later() {
    let w = World::new();
    let (on_time, late) = (w.open(), w.open());
    w.pass(ACCEPT_WITHIN);
    w.accept(on_time);
    assert_eq!(
        w.unsigned().try_expire(&late),
        Err(Ok(EscrowError::TooEarly))
    );
    w.pass(1);
    w.sign_id(&w.seller, "accept", late);
    assert_eq!(w.client().try_accept(&late), Err(Ok(EscrowError::TooLate)));
}

// ---- Expiry ----

#[test]
fn no_acceptance_means_refund_and_no_strike() {
    let w = World::new();
    let id = w.open();
    w.pass(ACCEPT_WITHIN + 1);
    w.unsigned().expire(&id);
    assert_eq!(w.state(id), State::Lapsed);
    w.assert_balances(1_000, 0, 0);
    assert_eq!(w.history(), (0, 0));
}

#[test]
fn accepted_but_not_delivered_means_refund_and_a_strike() {
    let w = World::new();
    let id = w.accepted();
    w.pass(DELIVER_WITHIN + 1);
    w.unsigned().expire(&id);
    assert_eq!(w.state(id), State::Failed);
    w.assert_balances(1_000, 0, 0);
    assert_eq!(w.history(), (0, 1));
}

#[test]
fn the_strike_says_whether_anything_was_delivered() {
    for (send_junk, reason) in [
        (false, Reason::NothingDelivered),
        (true, Reason::InvalidDelivery),
    ] {
        let w = World::new();
        let id = w.accepted();
        if send_junk {
            w.deliver(id, &w.junk());
        }
        w.pass(DELIVER_WITHIN + 1);
        w.unsigned().expire(&id);
        let strike = headsup_alarm::StrikeRecorded {
            reporter: w.escrow.clone(),
            seller: w.seller.clone(),
            buyer: w.buyer.clone(),
            order_id: id,
            reason,
        }
        .to_xdr(&w.env, &w.alarm);
        assert!(w.env.events().all().events().contains(&strike));
    }
}

#[test]
fn expire_works_only_once() {
    let w = World::new();
    let id = w.failed();
    assert_eq!(
        w.unsigned().try_expire(&id),
        Err(Ok(EscrowError::WrongState))
    );
    w.assert_balances(1_000, 0, 0);
    assert_eq!(w.history(), (0, 1));
}

#[test]
fn a_delivered_order_cannot_expire() {
    let w = World::new();
    let id = w.accepted();
    w.deliver(id, &w.good());
    w.pass(DELIVER_WITHIN + 1);
    assert_eq!(
        w.unsigned().try_expire(&id),
        Err(Ok(EscrowError::WrongState))
    );
    w.assert_balances(900, 0, 100);
}

// ---- Cure ----

#[test]
fn cure_removes_the_strike_and_pays_nothing() {
    let w = World::new();
    let id = w.failed();
    let record = w.good();
    assert!(w.cure(id, &record));
    assert!(w.emitted(Cured { id, record }));
    assert_eq!(w.state(id), State::Cured);
    assert_eq!(w.history(), (0, 0));
    w.assert_balances(1_000, 0, 0);
}

#[test]
fn a_bad_cure_leaves_the_strike_and_can_be_retried() {
    let w = World::new();
    let id = w.failed();
    assert!(!w.cure(id, &w.junk()));
    assert_eq!((w.state(id), w.history()), (State::Failed, (0, 1)));
    assert!(w.cure(id, &w.good()));
    assert_eq!(w.history(), (0, 0));
}

#[test]
fn cure_works_until_exactly_a_day_after_the_deadline() {
    let w = World::new();
    let (on_time, late) = (w.accepted(), w.accepted());
    w.pass(DELIVER_WITHIN + 1);
    w.unsigned().expire(&on_time);
    w.unsigned().expire(&late);
    w.pass(CURE_WINDOW - 1);
    assert!(w.cure(on_time, &w.good()));
    w.pass(1);
    let record = w.good();
    w.sign_record(&w.seller, "cure", late, &record);
    assert_eq!(
        w.client().try_cure(&late, &record),
        Err(Ok(EscrowError::TooLate))
    );
    assert_eq!(w.history(), (0, 1));
}

#[test]
fn each_action_is_refused_in_the_wrong_state() {
    let w = World::new();
    let wrong = Err(Ok(EscrowError::WrongState));
    let id = w.open();
    let record = w.good();
    w.sign_record(&w.seller, "deliver", id, &record);
    assert_eq!(w.client().try_deliver(&id, &record), wrong);
    w.sign_record(&w.seller, "cure", id, &record);
    assert_eq!(w.client().try_cure(&id, &record), wrong);

    w.accept(id);
    w.sign_id(&w.seller, "accept", id);
    assert_eq!(w.client().try_accept(&id), Err(Ok(EscrowError::WrongState)));

    w.deliver(id, &record);
    w.sign_record(&w.seller, "deliver", id, &record);
    assert_eq!(w.client().try_deliver(&id, &record), wrong);
    w.sign_record(&w.seller, "cure", id, &record);
    assert_eq!(w.client().try_cure(&id, &record), wrong);
}

// ---- Terms ----

#[test]
fn bad_terms_are_refused_and_no_money_moves() {
    let w = World::new();
    let e = &w.env;
    let ok = rule("f", Kind::Int, 0, 1);
    let mut nine = Vec::new(e);
    for name in ["a", "b", "c", "d", "e", "f", "g", "h", "i"] {
        nine.push_back(rule(name, Kind::Int, 0, 1));
    }
    for rules in [
        Vec::new(e),
        nine.clone(),
        vec![e, ok.clone(), ok.clone()],
        vec![e, rule("f", Kind::Int, 2, 1)],
        vec![e, rule("f", Kind::Text, 3, 2)],
        vec![e, rule("f", Kind::Text, -1, 2)],
        vec![e, rule("f", Kind::Blob, 0, 2049)],
        vec![
            e,
            rule("f", Kind::Text, 0, 1024),
            rule("g", Kind::Blob, 0, 1025),
        ],
        vec![e, rule("f", Kind::Time, 0, -1)],
        vec![e, rule("f", Kind::Time, 1, 300)],
    ] {
        let result = w.try_open(PRICE, &rules, ACCEPT_WITHIN, DELIVER_WITHIN);
        assert_eq!(result, Err(EscrowError::BadRules));
    }
    for amount in [0, -1, i128::MIN] {
        let result = w.try_open(amount, &w.rules(), ACCEPT_WITHIN, DELIVER_WITHIN);
        assert_eq!(result, Err(EscrowError::BadAmount));
    }
    for (accept, deliver) in [
        (9, 10),
        (3_601, 10),
        (10, 9),
        (10, 86_401),
        (u64::MAX, 10),
        (10, u64::MAX),
    ] {
        let result = w.try_open(PRICE, &w.rules(), accept, deliver);
        assert_eq!(result, Err(EscrowError::BadTiming));
    }
    w.assert_balances(1_000, 0, 0);

    // The edges themselves are fine.
    nine.pop_back();
    let largest = vec![
        e,
        rule("f", Kind::Text, 0, 1024),
        rule("g", Kind::Blob, 0, 1024),
    ];
    assert!(w.try_open(1, &nine, 10, 10).is_ok());
    assert!(w.try_open(1, &largest, 3_600, 86_400).is_ok());
}

#[test]
fn a_buyer_cannot_buy_from_itself() {
    let mut w = World::new();
    w.seller = w.buyer.clone();
    let result = w.try_open(PRICE, &w.rules(), ACCEPT_WITHIN, DELIVER_WITHIN);
    assert_eq!(result, Err(EscrowError::SelfDeal));
}

// ---- Wrong signers ----

#[test]
fn only_the_buyer_can_open_an_order_with_its_money() {
    let w = World::new();
    let (b, s, t, rules) = (&w.buyer, &w.seller, &w.token, w.rules());
    let args = (b, s, t, PRICE, &rules, ACCEPT_WITHIN, DELIVER_WITHIN).into_val(&w.env);
    w.sign(s, &w.escrow, "open", args);
    assert!(w
        .client()
        .try_open(b, s, t, &PRICE, &rules, &ACCEPT_WITHIN, &DELIVER_WITHIN)
        .is_err());
    w.assert_balances(1_000, 0, 0);
}

#[test]
fn only_the_seller_can_accept_deliver_or_cure() {
    let w = World::new();
    let stranger = Address::generate(&w.env);
    let record = w.good();

    let id = w.open();
    for signer in [&w.buyer, &stranger] {
        w.sign_id(signer, "accept", id);
        assert!(w.client().try_accept(&id).is_err());
    }
    assert!(w.unsigned().try_accept(&id).is_err());
    assert_eq!(w.state(id), State::Open);

    w.accept(id);
    for signer in [&w.buyer, &stranger] {
        w.sign_record(signer, "deliver", id, &record);
        assert!(w.client().try_deliver(&id, &record).is_err());
    }
    assert!(w.unsigned().try_deliver(&id, &record).is_err());
    assert_eq!(w.client().order(&id).bad_attempts, 0);

    w.pass(DELIVER_WITHIN + 1);
    w.unsigned().expire(&id);
    let record = w.good();
    for signer in [&w.buyer, &stranger] {
        w.sign_record(signer, "cure", id, &record);
        assert!(w.client().try_cure(&id, &record).is_err());
    }
    assert!(w.unsigned().try_cure(&id, &record).is_err());
    assert_eq!((w.state(id), w.history()), (State::Failed, (0, 1)));
}

#[test]
fn a_signature_for_one_order_does_not_work_for_another() {
    let w = World::new();
    let (first, second) = (w.open(), w.open());
    w.sign_id(&w.seller, "accept", first);
    assert!(w.client().try_accept(&second).is_err());
}

// ---- When the alarm fails ----

/// An alarm that can be switched off.
#[contract]
struct FlakyAlarm;

#[contractimpl]
impl FlakyAlarm {
    pub fn set_up(env: Env, up: bool) {
        env.storage().instance().set(&symbol_short!("up"), &up);
    }

    pub fn calls(env: Env) -> u32 {
        env.storage()
            .instance()
            .get(&symbol_short!("calls"))
            .unwrap_or(0)
    }

    pub fn record_delivery(env: Env, _reporter: Address, _seller: Address, _id: u64) {
        Self::count(env);
    }

    pub fn record_strike(env: Env, _r: Address, _s: Address, _b: Address, _i: u64, _why: Reason) {
        Self::count(env);
    }

    pub fn record_cure(env: Env, _reporter: Address, _seller: Address, _id: u64) {
        Self::count(env);
    }

    fn count(env: Env) {
        let storage = env.storage().instance();
        assert!(storage.get(&symbol_short!("up")).unwrap_or(false));
        storage.set(&symbol_short!("calls"), &(Self::calls(env.clone()) + 1));
    }
}

fn flaky_world() -> (World, Address) {
    let env = Env::default();
    let alarm = env.register(FlakyAlarm, ());
    (World::with_alarm(env, alarm.clone()), alarm)
}

#[test]
fn refund_works_when_the_alarm_fails_and_the_strike_is_sent_later() {
    let (w, alarm) = flaky_world();
    let alarm = FlakyAlarmClient::new(&w.env, &alarm);
    let id = w.accepted();
    w.pass(DELIVER_WITHIN + 1);
    w.unsigned().expire(&id);
    assert!(w.emitted(AlarmFailed { id }));
    w.assert_balances(1_000, 0, 0);
    assert_eq!(w.state(id), State::Failed);
    assert!(w.client().order(&id).unreported);

    assert_eq!(
        w.unsigned().try_report(&id),
        Err(Ok(EscrowError::AlarmUnavailable))
    );
    assert!(w.client().order(&id).unreported);

    alarm.set_up(&true);
    w.unsigned().report(&id);
    assert_eq!(alarm.calls(), 1);
    assert_eq!(
        w.unsigned().try_report(&id),
        Err(Ok(EscrowError::NothingToReport))
    );
    assert_eq!(alarm.calls(), 1);
}

#[test]
fn refund_works_when_the_alarm_does_not_exist() {
    let env = Env::default();
    let nobody = Address::generate(&env);
    let w = World::with_alarm(env, nobody);
    w.failed();
    w.assert_balances(1_000, 0, 0);
}

#[test]
fn seller_is_paid_when_the_alarm_fails_and_the_delivery_is_sent_later() {
    let (w, alarm) = flaky_world();
    let id = w.accepted();
    assert!(w.deliver(id, &w.good()));
    w.assert_balances(900, 0, 100);
    assert!(w.client().order(&id).unreported);
    FlakyAlarmClient::new(&w.env, &alarm).set_up(&true);
    w.unsigned().report(&id);
    assert!(!w.client().order(&id).unreported);
}

#[test]
fn curing_an_unreported_strike_drops_it() {
    let (w, alarm) = flaky_world();
    let id = w.failed();
    assert!(w.cure(id, &w.good()));
    FlakyAlarmClient::new(&w.env, &alarm).set_up(&true);
    assert_eq!(
        w.unsigned().try_report(&id),
        Err(Ok(EscrowError::NothingToReport))
    );
}

#[test]
fn cure_can_be_retried_if_the_alarm_is_down() {
    let (w, alarm) = flaky_world();
    let alarm = FlakyAlarmClient::new(&w.env, &alarm);
    alarm.set_up(&true);
    let id = w.failed();
    alarm.set_up(&false);
    let record = w.good();
    w.sign_record(&w.seller, "cure", id, &record);
    assert!(w.client().try_cure(&id, &record).is_err());
    assert_eq!(w.state(id), State::Failed);
    alarm.set_up(&true);
    assert!(w.cure(id, &record));
}

// ---- When the money cannot be sent ----

#[test]
fn a_payout_that_cannot_be_sent_can_be_claimed_later() {
    let w = World::new();
    let id = w.accepted();
    w.set_authorized(&w.seller, false);
    assert!(w.deliver(id, &w.good()));
    assert!(w.emitted(PayoutFailed {
        id,
        to: w.seller.clone(),
        amount: PRICE
    }));
    assert_eq!(w.state(id), State::Delivered);
    assert_eq!(w.client().order(&id).owed_to, Some(w.seller.clone()));
    w.assert_balances(900, 100, 0);
    // The seller did its job, so it still gets credit.
    assert_eq!(w.history(), (1, 0));

    // Still frozen: the claim fails and stays open.
    assert!(w.unsigned().try_claim(&id).is_err());
    assert_eq!(w.client().order(&id).owed_to, Some(w.seller.clone()));

    w.set_authorized(&w.seller, true);
    w.unsigned().claim(&id);
    w.assert_balances(900, 0, 100);
    assert_eq!(
        w.unsigned().try_claim(&id),
        Err(Ok(EscrowError::NothingOwed))
    );
}

#[test]
fn a_refund_that_cannot_be_sent_survives_a_cure_and_goes_to_the_buyer() {
    let w = World::new();
    let id = w.accepted();
    w.set_authorized(&w.buyer, false);
    w.pass(DELIVER_WITHIN + 1);
    w.unsigned().expire(&id);
    assert_eq!(w.history(), (0, 1));
    w.assert_balances(900, 100, 0);

    assert!(w.cure(id, &w.good()));
    w.set_authorized(&w.buyer, true);
    w.unsigned().claim(&id);
    w.assert_balances(1_000, 0, 0);
}

#[test]
fn there_is_nothing_to_claim_on_a_normal_order() {
    let w = World::new();
    let id = w.accepted();
    let nothing = Err(Ok(EscrowError::NothingOwed));
    assert_eq!(w.unsigned().try_claim(&id), nothing);
    w.deliver(id, &w.good());
    assert_eq!(w.unsigned().try_claim(&id), nothing);
}

/// A token that keeps one unit of every transfer.
#[contract]
struct FeeToken;

#[contractimpl]
impl FeeToken {
    pub fn balance(env: Env, id: Address) -> i128 {
        env.storage().instance().get(&id).unwrap_or(0)
    }

    pub fn transfer(env: Env, _from: Address, to: Address, amount: i128) {
        let balance = Self::balance(env.clone(), to.clone());
        env.storage().instance().set(&to, &(balance + amount - 1));
    }
}

#[test]
fn a_token_that_delivers_less_than_promised_is_refused() {
    let mut w = World::new();
    w.token = w.env.register(FeeToken, ());
    let result = w.try_open(PRICE, &w.rules(), ACCEPT_WITHIN, DELIVER_WITHIN);
    assert_eq!(result, Err(EscrowError::ShortTransfer));
}

// ---- Storage ----

impl World {
    /// Ledgers of life left for (the order, the contract itself).
    fn life(&self, id: u64) -> (u32, u32) {
        self.env.as_contract(&self.escrow, || {
            let storage = self.env.storage();
            (
                storage.persistent().get_ttl(&DataKey::Order(id)),
                storage.instance().get_ttl(),
            )
        })
    }

    /// Lets time pass with ledgers closing every 3 seconds, against about 5 today, and checks that
    /// the order stays stored throughout. The check comes first, because looking at an archived entry
    /// in a test restores it.
    fn pass_fast(&self, id: u64, secs: u64) {
        let ledgers = (secs / 3) as u32;
        assert!(self.life(id).0 > ledgers, "the order would be archived");
        self.pass(secs);
        self.skip_ledgers(ledgers);
    }

    fn skip_ledgers(&self, ledgers: u32) {
        let ledger = self.env.ledger();
        ledger.set_sequence_number(ledger.sequence() + ledgers);
    }

    fn open_longest(&self) -> u64 {
        self.try_open(PRICE, &self.rules(), MAX_ACCEPT_WINDOW, MAX_DELIVER_WINDOW)
            .unwrap()
    }
}

#[test]
fn orders_are_kept_longer_than_they_can_be_active() {
    let w = World::new();
    let id = w.open_longest();
    let longest = ((MAX_ACCEPT_WINDOW + MAX_DELIVER_WINDOW + CURE_WINDOW) / 5) as u32;
    assert!(w.life(id).0 > longest);
}

#[test]
fn the_longest_order_is_still_stored_at_every_last_moment() {
    let w = World::new();
    let id = w.open_longest();
    w.pass_fast(id, MAX_ACCEPT_WINDOW);
    w.accept(id);

    w.pass_fast(id, MAX_DELIVER_WINDOW);
    assert_eq!(w.unsigned().try_expire(&id), Err(Ok(EscrowError::TooEarly)));
    w.pass(1);
    w.unsigned().expire(&id);
    w.assert_balances(1_000, 0, 0);
    assert_eq!(w.history(), (0, 1));

    w.pass_fast(id, CURE_WINDOW - 1);
    assert!(w.cure(id, &w.good()));
    assert_eq!(w.history(), (0, 0));
}

/// Even with no `accept` and no `expire` until a day after the cure window would have closed.
#[test]
fn a_forgotten_order_is_still_stored_after_its_margin_and_can_be_refunded() {
    let w = World::new();
    let id = w.open_longest();
    let longest = MAX_ACCEPT_WINDOW + MAX_DELIVER_WINDOW + CURE_WINDOW;
    w.pass_fast(id, longest + DAY - 3);
    w.unsigned().expire(&id);
    w.assert_balances(1_000, 0, 0);
}

/// Archived is not deleted. The network restores the entry for whoever uses it next, so late calls
/// cost more but no money is lost.
#[test]
fn archived_orders_still_refund_pay_out_and_report() {
    let w = World::new();
    let (unaccepted, undelivered) = (w.open(), w.accepted());
    let owed = w.accepted();
    w.pass(DELIVER_WITHIN + 1);
    w.set_authorized(&w.buyer, false);
    w.unsigned().expire(&owed);
    w.set_authorized(&w.buyer, true);
    w.assert_balances(700, 300, 0);

    w.skip_ledgers(2_000_000);
    w.unsigned().expire(&unaccepted);
    w.unsigned().expire(&undelivered);
    w.unsigned().claim(&owed);
    w.assert_balances(1_000, 0, 0);
    assert_eq!(w.state(unaccepted), State::Lapsed);
    assert_eq!(w.history(), (0, 2));
}

#[test]
fn an_unreported_strike_survives_being_archived() {
    let (w, alarm) = flaky_world();
    let id = w.failed();
    assert!(w.client().order(&id).unreported);
    w.skip_ledgers(2_000_000);
    FlakyAlarmClient::new(&w.env, &alarm).set_up(&true);
    w.unsigned().report(&id);
    assert!(!w.client().order(&id).unreported);
}

#[test]
fn buyers_and_sellers_do_not_pay_to_keep_the_contracts_alive() {
    let w = World::new();
    let lives = || {
        [&w.escrow, &w.alarm].map(|contract| {
            w.env
                .as_contract(contract, || w.env.storage().instance().get_ttl())
        })
    };
    let before = lives();
    let paid = w.accepted();
    w.deliver(paid, &w.good());
    let failed = w.failed();
    w.cure(failed, &w.good());
    assert_eq!(lives(), before);
}

/// Shared storage that grew on the first order would be charged to whoever placed it.
#[test]
fn the_first_order_adds_nothing_to_the_contracts_own_storage() {
    let w = World::new();
    let size = || {
        w.env.as_contract(&w.escrow, || {
            w.env.storage().instance().all().to_xdr(&w.env).len()
        })
    };
    let before = size();
    w.open();
    assert_eq!(size(), before);
}

// ---- Dodging a strike ----

/// A seller that is a contract account. While its signature is being checked it runs `expire`.
#[contract]
struct SneakySeller;

#[contractimpl]
impl SneakySeller {
    pub fn aim(env: Env, escrow: Address, id: u64) {
        env.storage()
            .instance()
            .set(&symbol_short!("aim"), &(escrow, id));
    }

    #[allow(non_snake_case)]
    pub fn __check_auth(env: Env, _payload: Val, _signature: Val, _contexts: Val) {
        let (escrow, id): (Address, u64) =
            env.storage().instance().get(&symbol_short!("aim")).unwrap();
        EscrowClient::new(&env, &escrow).expire(&id);
    }
}

#[test]
fn a_seller_cannot_dodge_a_strike_by_expiring_from_inside_the_alarm() {
    use soroban_sdk::xdr;
    let mut w = World::new();
    let id = {
        let id = w.open();
        w.accept(id);
        id
    };
    // Put the sneaky contract behind the seller's address once the order is accepted.
    let sneaky = w.env.register_at(&w.seller, SneakySeller, ());
    w.seller = sneaky.clone();
    SneakySellerClient::new(&w.env, &sneaky).aim(&w.escrow, &id);
    w.pass(DELIVER_WITHIN + 1);

    // The seller reports something harmless about itself. The alarm checks its signature, which
    // runs `expire`, which cannot call back into the alarm.
    let args: std::vec::Vec<xdr::ScVal> = std::vec![
        xdr::ScVal::Address((&sneaky).into()),
        xdr::ScVal::Address((&sneaky).into()),
        xdr::ScVal::U64(1),
    ];
    let entry = xdr::SorobanAuthorizationEntry {
        credentials: xdr::SorobanCredentials::Address(xdr::SorobanAddressCredentials {
            address: (&sneaky).into(),
            nonce: 1,
            signature_expiration_ledger: w.env.ledger().sequence() + 100,
            signature: xdr::ScVal::Void,
        }),
        root_invocation: xdr::SorobanAuthorizedInvocation {
            function: xdr::SorobanAuthorizedFunction::ContractFn(xdr::InvokeContractArgs {
                contract_address: (&w.alarm).into(),
                function_name: "record_delivery".try_into().unwrap(),
                args: args.try_into().unwrap(),
            }),
            sub_invocations: Default::default(),
        },
    };
    w.env.set_auths(&[entry]);
    AlarmClient::new(&w.env, &w.alarm).record_delivery(&sneaky, &sneaky, &1);

    // It worked, as far as it goes: the order failed and the alarm heard nothing.
    assert_eq!(w.state(id), State::Failed);
    w.assert_balances(1_000, 0, 0);
    assert_eq!(w.history(), (0, 0));

    // But the escrow remembers, and anyone can finish the job.
    w.unsigned().report(&id);
    assert_eq!(w.history(), (0, 1));
    let level = AlarmClient::new(&w.env, &w.alarm).level(
        &vec![&w.env, w.escrow.clone()],
        &w.seller,
        &LevelPolicy::default(),
    );
    assert_eq!(level, Level::Red);
}

// ---- Invariant ----

/// Small repeatable generator, so a failure can be replayed from its seed.
struct Rng(u64);

impl Rng {
    fn below(&mut self, n: u64) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0 % n
    }
}

/// Runs random actions, valid or not, and checks after each one that the escrow holds exactly what
/// it still owes. Signatures are not the subject here, so this test alone allows all of them.
fn check_escrow_holds_exactly_what_it_owes(seeds: core::ops::RangeInclusive<u64>) {
    const STEPS: u32 = 60;
    let mut seen: std::vec::Vec<State> = std::vec![];
    let (mut worked, mut claims) = (0, 0);

    for seed in seeds {
        let mut rng = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15));
        let env = Env::new_with_config(EnvTestConfig {
            capture_snapshot_at_drop: false,
        });
        let alarm = env.register(Alarm, (STRIKE_TTL,));
        let w = World::with_alarm(env, alarm);
        w.env.mock_all_auths();
        let c = w.client();
        let admin = StellarAssetClient::new(&w.env, &w.token);
        let mut last = 0u64;

        for _ in 0..STEPS {
            let action = rng.below(12);
            // Usually an order this action could work on, otherwise any, or one that does not exist.
            let suitable = (1..=last).rev().find(|id| {
                let order = c.order(id);
                match action {
                    2 | 3 => order.state == State::Open,
                    4..=8 => order.state == State::Accepted,
                    9 => order.state == State::Failed,
                    _ => order.owed_to.is_some(),
                }
            });
            let id = match suitable {
                Some(id) if rng.below(4) > 0 => id,
                _ => rng.below(last + 1) + 1,
            };
            let ok = match action {
                0 | 1 => {
                    let amount = rng.below(60) as i128;
                    let opened = c
                        .try_open(&w.buyer, &w.seller, &w.token, &amount, &w.rules(), &30, &40)
                        .is_ok();
                    last += u64::from(opened);
                    opened
                }
                2 | 3 => c.try_accept(&id).is_ok(),
                4 | 5 => c.try_deliver(&id, &w.good()).is_ok(),
                6 => c.try_deliver(&id, &w.junk()).is_ok(),
                7 | 8 => c.try_expire(&id).is_ok(),
                9 => c.try_cure(&id, &w.good()).is_ok(),
                10 => {
                    let claimed = c.try_claim(&id).is_ok();
                    claims += u32::from(claimed);
                    claimed
                }
                _ => {
                    let who = [&w.buyer, &w.seller][rng.below(2) as usize];
                    admin.set_authorized(who, &(rng.below(2) == 0));
                    true
                }
            };
            worked += u32::from(ok);
            w.pass(rng.below(15));

            let owed: i128 = (1..=last)
                .map(|id| c.order(&id))
                .filter(|o| matches!(o.state, State::Open | State::Accepted) || o.owed_to.is_some())
                .map(|o| o.amount)
                .sum();
            assert_eq!(w.balance(&w.escrow), owed, "seed {seed}");
            let total = w.balance(&w.buyer) + w.balance(&w.seller) + owed;
            assert_eq!(total, BUYER_FUNDS, "seed {seed}");
        }
        for id in 1..=last {
            let state = c.order(&id).state;
            if !seen.contains(&state) {
                seen.push(state);
            }
        }
    }
    // Guard against a run that proves nothing: every state and some claims must have been reached.
    assert_eq!(seen.len(), 6, "only reached {seen:?}");
    assert!(claims > 0 && worked > 125, "{claims} claims, {worked} ok");
}

// Four groups of seeds, so they run side by side.

#[test]
fn escrow_always_holds_exactly_what_it_owes_1() {
    check_escrow_holds_exactly_what_it_owes(1..=10);
}

#[test]
fn escrow_always_holds_exactly_what_it_owes_2() {
    check_escrow_holds_exactly_what_it_owes(11..=20);
}

#[test]
fn escrow_always_holds_exactly_what_it_owes_3() {
    check_escrow_holds_exactly_what_it_owes(21..=30);
}

#[test]
fn escrow_always_holds_exactly_what_it_owes_4() {
    check_escrow_holds_exactly_what_it_owes(31..=40);
}
