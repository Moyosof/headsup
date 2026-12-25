//! The full story from SPEC section 7, with the three real contracts and a real asset.
//!
//! Every signature is for exactly one call by exactly one account. The guards sign nothing: they
//! are contracts, and the money they hold can only move the way their own code allows.

use headsup_alarm::{Alarm, AlarmClient};
use headsup_escrow::{Escrow, EscrowClient};
use headsup_guard::{Caps, Decision, Guard, GuardClient, Why};
use headsup_interface::{
    alarm::{Level, LevelPolicy},
    escrow::{Delivery, Field, Kind, Rule, State},
};
use soroban_sdk::{
    map, symbol_short,
    testutils::{Address as _, Ledger as _, MockAuth, MockAuthInvoke},
    token::{StellarAssetClient, TokenClient},
    vec, Address, Env, IntoVal, Val, Vec,
};

const START: u64 = 1_800_000_000;
const ACCEPT_WITHIN: u64 = 60;
const DELIVER_WITHIN: u64 = 60;
const FUNDS: i128 = 1_000;
const PRICE: i128 = 10;

struct Agent {
    key: Address,
    guard: Address,
}

struct Story {
    env: Env,
    alarm: Address,
    escrow: Address,
    token: Address,
    agents: std::vec::Vec<Agent>,
}

impl Story {
    fn new() -> Self {
        let env = Env::default();
        env.ledger().set_timestamp(START);
        let alarm = env.register(Alarm, (7 * 24 * 60 * 60u64,));
        let escrow = env.register(Escrow, (alarm.clone(),));
        let issuer = Address::generate(&env);
        let token = env
            .register_stellar_asset_contract_v2(issuer.clone())
            .address();
        let mut story = Self {
            env,
            alarm,
            escrow,
            token,
            agents: std::vec![],
        };
        for _ in 0..5 {
            let env = &story.env;
            let (owner, key) = (Address::generate(env), Address::generate(env));
            let caps = Caps {
                per_order: 100,
                per_day: 200,
                new_seller: 20,
                amber: 50,
                instant: 0,
            };
            let guard = env.register(
                Guard,
                (
                    &owner,
                    &key,
                    &story.alarm,
                    &story.escrow,
                    &story.token,
                    vec![env, story.escrow.clone()],
                    LevelPolicy::default(),
                    caps,
                ),
            );
            story.sign(&issuer, &story.token, "mint", (&guard, FUNDS).into_val(env));
            StellarAssetClient::new(env, &story.token).mint(&guard, &FUNDS);
            story.agents.push(Agent { key, guard });
        }
        story
    }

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

    fn rules(&self) -> Vec<Rule> {
        let rule = |name, kind, min, max| Rule {
            name,
            kind,
            min,
            max,
        };
        vec![
            &self.env,
            rule(symbol_short!("price"), Kind::Int, 1, 1_000_000),
            rule(symbol_short!("at"), Kind::Time, 0, 300),
        ]
    }

    fn record(&self, price: i128) -> Delivery {
        let now = self.env.ledger().timestamp() as i128;
        map![
            &self.env,
            (symbol_short!("price"), Field::Int(price)),
            (symbol_short!("at"), Field::Int(now))
        ]
    }

    fn buy(&self, agent: usize, seller: &Address) -> Decision {
        let Agent { key, guard } = &self.agents[agent - 1];
        let (rules, a, d) = (self.rules(), ACCEPT_WITHIN, DELIVER_WITHIN);
        let args = (seller, &self.token, PRICE, &rules, a, d).into_val(&self.env);
        self.sign(key, guard, "buy", args);
        GuardClient::new(&self.env, guard).buy(seller, &self.token, &PRICE, &rules, &a, &d)
    }

    fn escrow(&self) -> EscrowClient<'_> {
        EscrowClient::new(&self.env, &self.escrow)
    }

    fn accept(&self, seller: &Address, id: u64) {
        self.sign(seller, &self.escrow, "accept", (id,).into_val(&self.env));
        self.escrow().accept(&id);
    }

    fn deliver(&self, seller: &Address, id: u64, record: &Delivery) -> bool {
        let args = (id, record).into_val(&self.env);
        self.sign(seller, &self.escrow, "deliver", args);
        self.escrow().deliver(&id, record)
    }

    fn cure(&self, seller: &Address, id: u64, record: &Delivery) -> bool {
        let args = (id, record).into_val(&self.env);
        self.sign(seller, &self.escrow, "cure", args);
        self.escrow().cure(&id, record)
    }

    /// Called with no signatures at all: anyone can do this.
    fn expire_after_deadline(&self, id: u64) {
        let now = self.env.ledger().timestamp();
        self.env.ledger().set_timestamp(now + DELIVER_WITHIN + 1);
        self.env.set_auths(&[]);
        self.escrow().expire(&id);
    }

    fn level(&self, seller: &Address) -> Level {
        let reporters = vec![&self.env, self.escrow.clone()];
        AlarmClient::new(&self.env, &self.alarm).level(&reporters, seller, &LevelPolicy::default())
    }

    fn balance(&self, of: &Address) -> i128 {
        TokenClient::new(&self.env, &self.token).balance(of)
    }

    fn agent_balances(&self) -> std::vec::Vec<i128> {
        self.agents.iter().map(|a| self.balance(&a.guard)).collect()
    }
}

#[test]
fn act_1_one_alarm_and_everyone_is_safe() {
    let s = Story::new();
    let faulty = Address::generate(&s.env);

    // Agent 1 buys. The money is held, not paid.
    assert_eq!(s.buy(1, &faulty), Decision::Held(1));
    assert_eq!(s.agent_balances(), [990, 1_000, 1_000, 1_000, 1_000]);
    assert_eq!((s.balance(&s.escrow), s.balance(&faulty)), (10, 0));

    // The seller agrees to the terms, then sends junk. The contract rejects it.
    s.accept(&faulty, 1);
    assert!(!s.deliver(&faulty, 1, &s.record(0)));
    assert_eq!((s.balance(&s.escrow), s.balance(&faulty)), (10, 0));
    assert_eq!(s.level(&faulty), Level::New);

    // The deadline passes. Agent 1 is refunded and the strike lands.
    s.expire_after_deadline(1);
    assert_eq!(s.escrow().order(&1).state, State::Failed);
    assert_eq!(s.level(&faulty), Level::Red);
    assert_eq!(s.agent_balances(), [1_000; 5]);

    // Agents 2 to 5 have never met this seller. All of them refuse it.
    for agent in 2..=5 {
        assert_eq!(s.buy(agent, &faulty), Decision::Refused(Why::SellerRed));
    }
    // So does agent 1, if it tries again.
    assert_eq!(s.buy(1, &faulty), Decision::Refused(Why::SellerRed));

    // Nobody lost anything, the seller earned nothing, and the escrow is empty.
    assert_eq!(s.agent_balances(), [1_000; 5]);
    assert_eq!((s.balance(&s.escrow), s.balance(&faulty)), (0, 0));
}

#[test]
fn act_2_an_honest_seller_recovers() {
    let s = Story::new();
    let honest = Address::generate(&s.env);

    // One missed deadline while still new.
    assert_eq!(s.buy(1, &honest), Decision::Held(1));
    s.accept(&honest, 1);
    s.expire_after_deadline(1);
    assert_eq!(s.level(&honest), Level::Red);
    assert_eq!(s.buy(2, &honest), Decision::Refused(Why::SellerRed));

    // It delivers late, for free, and can sell again.
    assert!(s.cure(&honest, 1, &s.record(42)));
    assert_eq!(s.escrow().order(&1).state, State::Cured);
    assert_eq!(s.level(&honest), Level::New);
    assert_eq!(s.balance(&honest), 0);

    assert_eq!(s.buy(2, &honest), Decision::Held(2));
    s.accept(&honest, 2);
    assert!(s.deliver(&honest, 2, &s.record(42)));

    // Agent 1 got its money back, agent 2 paid once, and the seller earned one sale.
    assert_eq!(s.agent_balances(), [1_000, 990, 1_000, 1_000, 1_000]);
    assert_eq!((s.balance(&s.escrow), s.balance(&honest)), (0, 10));
}

#[test]
fn an_honest_seller_can_keep_selling_but_history_earns_nothing() {
    let s = Story::new();
    let honest = Address::generate(&s.env);
    for id in 1..=6 {
        assert_eq!(s.buy(1, &honest), Decision::Held(id));
        s.accept(&honest, id);
        assert!(s.deliver(&honest, id, &s.record(42)));
        assert_eq!(s.level(&honest), Level::New);
    }
    assert_eq!(s.balance(&honest), 60);
}

/// A seller can sell to itself in a worthless token as often as it likes. With the default policy
/// that buys nothing: its first real failure still warns everyone.
#[test]
fn faked_deliveries_do_not_soften_the_first_strike() {
    let s = Story::new();
    let env = &s.env;
    let (cheat, puppet) = (Address::generate(env), Address::generate(env));

    let worthless = env
        .register_stellar_asset_contract_v2(cheat.clone())
        .address();
    s.sign(&cheat, &worthless, "mint", (&puppet, 5i128).into_val(env));
    StellarAssetClient::new(env, &worthless).mint(&puppet, &5);
    let (rules, a, d) = (s.rules(), ACCEPT_WITHIN, DELIVER_WITHIN);
    for id in 1..=5 {
        env.mock_auths(&[MockAuth {
            address: &puppet,
            invoke: &MockAuthInvoke {
                contract: &s.escrow,
                fn_name: "open",
                args: (&puppet, &cheat, &worthless, 1i128, &rules, a, d).into_val(env),
                sub_invokes: &[MockAuthInvoke {
                    contract: &worthless,
                    fn_name: "transfer",
                    args: (&puppet, &s.escrow, 1i128).into_val(env),
                    sub_invokes: &[],
                }],
            },
        }]);
        s.escrow()
            .open(&puppet, &cheat, &worthless, &1, &rules, &a, &d);
        s.accept(&cheat, id);
        assert!(s.deliver(&cheat, id, &s.record(42)));
    }

    // The fakes were counted, and would have been enough under the graded policy.
    let reporters = vec![env, s.escrow.clone()];
    let alarm = AlarmClient::new(env, &s.alarm);
    let graded = || alarm.level(&reporters, &cheat, &LevelPolicy::graded());
    assert_eq!(alarm.stats(&s.escrow, &cheat).delivered, 5);
    assert_eq!(graded(), Level::Green);
    assert_eq!(s.level(&cheat), Level::New);

    // They do not open instant payments, which nothing checks.
    let Agent { key, guard } = &s.agents[0];
    s.sign(
        key,
        guard,
        "pay_instant",
        (&cheat, &s.token, 1i128).into_val(env),
    );
    assert_eq!(
        GuardClient::new(env, guard).pay_instant(&cheat, &s.token, &1),
        Decision::Refused(Why::NotGreen)
    );

    // Agent 1 buys. The cheat accepts and delivers nothing.
    assert_eq!(s.buy(1, &cheat), Decision::Held(6));
    s.accept(&cheat, 6);
    s.expire_after_deadline(6);

    // The graded policy would have let agents 2 to 5 buy. The default does not.
    assert_eq!(graded(), Level::Amber);
    assert_eq!(s.level(&cheat), Level::Red);
    for agent in 2..=5 {
        assert_eq!(s.buy(agent, &cheat), Decision::Refused(Why::SellerRed));
    }
    assert_eq!(s.agent_balances(), [1_000; 5]);
    assert_eq!((s.balance(&s.escrow), s.balance(&cheat)), (0, 0));
}
