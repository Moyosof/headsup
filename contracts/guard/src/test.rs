extern crate std;

use super::*;
use headsup_alarm::{Alarm, AlarmClient as AlarmTestClient};
use headsup_escrow::{Escrow, EscrowClient as EscrowTestClient};
use headsup_interface::{alarm::Reason, escrow::Kind};
use soroban_sdk::{
    testutils::{
        storage::Instance as _, Address as _, Events as _, Ledger as _, MockAuth, MockAuthInvoke,
    },
    token::StellarAssetClient,
    Event as _, Val,
};

/// Noon, so a test does not cross midnight by accident.
const START: u64 = 1_000 * DAY + DAY / 2;
const FUNDS: i128 = 10_000;

fn caps() -> Caps {
    Caps {
        per_order: 100,
        per_day: 250,
        new_seller: 20,
        amber: 50,
        instant: 10,
    }
}

/// A guard with the real alarm, escrow and asset. The guard also trusts `reporter`, which lets a
/// test set a seller's history directly. It uses the graded policy, because the strict default never
/// reaches Green or Amber. tests/story.rs builds history through the escrow only.
struct World {
    env: Env,
    owner: Address,
    agent: Address,
    seller: Address,
    reporter: Address,
    alarm: Address,
    escrow: Address,
    token: Address,
    guard: Address,
}

impl World {
    fn new() -> Self {
        let env = Env::default();
        env.ledger().set_timestamp(START);
        let someone = || Address::generate(&env);
        let (owner, agent, seller, reporter) = (someone(), someone(), someone(), someone());
        let issuer = someone();
        let token = env
            .register_stellar_asset_contract_v2(issuer.clone())
            .address();
        let alarm = env.register(Alarm, (7 * DAY,));
        let escrow = env.register(Escrow, (alarm.clone(),));
        let reporters = vec![&env, escrow.clone(), reporter.clone()];
        let guard = env.register(
            Guard,
            (
                &owner,
                &agent,
                &alarm,
                &escrow,
                &token,
                reporters,
                LevelPolicy::graded(),
                caps(),
            ),
        );
        let w = Self {
            env,
            owner,
            agent,
            seller,
            reporter,
            alarm,
            escrow,
            token,
            guard,
        };
        let args = (&w.guard, FUNDS).into_val(&w.env);
        w.sign(&issuer, &w.token, "mint", args);
        StellarAssetClient::new(&w.env, &w.token).mint(&w.guard, &FUNDS);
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

    fn client(&self) -> GuardClient<'_> {
        GuardClient::new(&self.env, &self.guard)
    }

    fn rules(&self) -> Vec<Rule> {
        vec![
            &self.env,
            Rule {
                name: symbol_short!("price"),
                kind: Kind::Int,
                min: 1,
                max: 1_000,
            },
        ]
    }

    fn sign_buy(&self, signer: &Address, amount: i128) {
        let args = (
            &self.seller,
            &self.token,
            amount,
            self.rules(),
            60u64,
            60u64,
        );
        self.sign(signer, &self.guard, "buy", args.into_val(&self.env));
    }

    /// Buys, and checks that `preview` said the same just before.
    fn buy(&self, amount: i128) -> Decision {
        let preview = self.client().preview(&self.seller, &self.token, &amount);
        self.sign_buy(&self.agent, amount);
        let (s, t) = (&self.seller, &self.token);
        let decision = self.client().buy(s, t, &amount, &self.rules(), &60, &60);
        match decision {
            Decision::Held(_) => assert_eq!(preview, Decision::Allowed),
            other => assert_eq!(preview, other),
        }
        decision
    }

    fn sign_instant(&self, signer: &Address, amount: i128) {
        let args = (&self.seller, &self.token, amount).into_val(&self.env);
        self.sign(signer, &self.guard, "pay_instant", args);
    }

    fn pay_instant(&self, amount: i128) -> Decision {
        self.sign_instant(&self.agent, amount);
        self.client()
            .pay_instant(&self.seller, &self.token, &amount)
    }

    fn deliveries(&self, count: u64) {
        let (r, s) = (&self.reporter, &self.seller);
        for id in 0..count {
            let args = (r, s, id).into_val(&self.env);
            self.sign(r, &self.alarm, "record_delivery", args);
            AlarmTestClient::new(&self.env, &self.alarm).record_delivery(r, s, &id);
        }
    }

    fn strike(&self) {
        let (r, s, buyer) = (&self.reporter, &self.seller, &self.owner);
        let reason = Reason::NothingDelivered;
        let args = (r, s, buyer, 1u64, reason).into_val(&self.env);
        self.sign(r, &self.alarm, "record_strike", args);
        AlarmTestClient::new(&self.env, &self.alarm).record_strike(r, s, buyer, &1, &reason);
    }

    fn balance(&self, of: &Address) -> i128 {
        TokenClient::new(&self.env, &self.token).balance(of)
    }

    fn as_owner(&self, fn_name: &str, args: impl IntoVal<Env, Vec<Val>>) -> GuardClient<'_> {
        self.sign(&self.owner, &self.guard, fn_name, args.into_val(&self.env));
        self.client()
    }
}

// ---- Each level ----

#[test]
fn new_seller_is_held_up_to_the_small_cap() {
    let w = World::new();
    assert_eq!(w.buy(20), Decision::Held(1));
    assert_eq!(w.buy(21), Decision::Refused(Why::OverSellerCap));
    assert_eq!(w.balance(&w.guard), FUNDS - 20);
    assert_eq!(w.balance(&w.escrow), 20);
    assert_eq!(w.balance(&w.seller), 0);
}

#[test]
fn green_seller_is_held_up_to_the_order_cap() {
    let w = World::new();
    w.deliveries(5);
    assert_eq!(w.buy(100), Decision::Held(1));
    assert_eq!(w.buy(101), Decision::Refused(Why::OverOrderCap));
}

#[test]
fn amber_seller_is_held_up_to_the_reduced_cap() {
    let w = World::new();
    w.deliveries(5);
    w.strike();
    assert_eq!(w.buy(50), Decision::Held(1));
    assert_eq!(w.buy(51), Decision::Refused(Why::OverSellerCap));
}

#[test]
fn red_seller_is_refused_with_an_event_and_no_money_moves() {
    let w = World::new();
    w.strike();
    assert_eq!(w.buy(1), Decision::Refused(Why::SellerRed));
    let proof = Refused {
        seller: w.seller.clone(),
        token: w.token.clone(),
        amount: 1,
        why: Why::SellerRed,
    };
    assert_eq!(
        w.env.events().all(),
        std::vec![proof.to_xdr(&w.env, &w.guard)]
    );
    assert_eq!(w.balance(&w.guard), FUNDS);
}

// ---- Instant payments ----

#[test]
fn green_seller_can_be_paid_instantly_up_to_the_instant_cap() {
    let w = World::new();
    w.deliveries(5);
    assert_eq!(w.pay_instant(10), Decision::Paid);
    assert_eq!(w.balance(&w.seller), 10);
    assert_eq!(w.pay_instant(11), Decision::Refused(Why::OverSellerCap));
    assert_eq!(w.pay_instant(101), Decision::Refused(Why::OverOrderCap));
    assert_eq!(w.balance(&w.seller), 10);
}

#[test]
fn instant_payment_is_refused_unless_the_seller_is_green() {
    let w = World::new();
    assert_eq!(w.pay_instant(1), Decision::Refused(Why::NotGreen));
    w.strike();
    assert_eq!(w.pay_instant(1), Decision::Refused(Why::SellerRed));
    w.deliveries(5);
    assert_eq!(w.pay_instant(1), Decision::Refused(Why::NotGreen));
    assert_eq!(w.balance(&w.seller), 0);
}

#[test]
fn instant_payments_use_the_same_daily_budget_and_pause() {
    let w = World::new();
    w.deliveries(5);
    assert_eq!(w.buy(100), Decision::Held(1));
    assert_eq!(w.buy(100), Decision::Held(2));
    assert_eq!(w.buy(45), Decision::Held(3));
    assert_eq!(w.pay_instant(6), Decision::Refused(Why::OverDailyCap));
    assert_eq!(w.pay_instant(5), Decision::Paid);
    w.as_owner("set_paused", (true,)).set_paused(&true);
    assert_eq!(w.pay_instant(1), Decision::Refused(Why::Paused));
}

// ---- Daily budget ----

#[test]
fn daily_budget_is_enforced_exactly_and_resets_at_midnight_utc() {
    let w = World::new();
    w.deliveries(5);
    assert_eq!(w.buy(100), Decision::Held(1));
    assert_eq!(w.buy(100), Decision::Held(2));
    assert_eq!(w.buy(51), Decision::Refused(Why::OverDailyCap));
    assert_eq!(w.buy(50), Decision::Held(3));
    assert_eq!(w.buy(1), Decision::Refused(Why::OverDailyCap));

    let midnight = 1_001 * DAY;
    w.env.ledger().set_timestamp(midnight - 1);
    assert_eq!(w.buy(1), Decision::Refused(Why::OverDailyCap));
    w.env.ledger().set_timestamp(midnight);
    assert_eq!(w.buy(100), Decision::Held(4));
}

#[test]
fn a_refund_returns_the_money_but_not_the_daily_budget() {
    let w = World::new();
    w.deliveries(5);
    for id in 1..=2 {
        assert_eq!(w.buy(100), Decision::Held(id));
    }
    w.env.ledger().set_timestamp(START + 61);
    let escrow = EscrowTestClient::new(&w.env, &w.escrow);
    escrow.expire(&1);
    escrow.expire(&2);
    assert_eq!(w.balance(&w.guard), FUNDS);
    assert_eq!(w.buy(51), Decision::Refused(Why::OverDailyCap));
}

#[test]
fn a_failed_purchase_does_not_use_up_budget() {
    let w = World::new();
    w.deliveries(5);
    let (s, t) = (&w.seller, &w.token);
    // Terms the escrow rejects: 1 second is too short.
    let args = (s, t, 100i128, w.rules(), 1u64, 60u64).into_val(&w.env);
    w.sign(&w.agent, &w.guard, "buy", args);
    assert!(w.client().try_buy(s, t, &100, &w.rules(), &1, &60).is_err());
    assert_eq!(w.balance(&w.guard), FUNDS);
    for id in 1..=2 {
        assert_eq!(w.buy(100), Decision::Held(id));
    }
    assert_eq!(w.buy(50), Decision::Held(3));
}

// ---- Pause and order of checks ----

#[test]
fn a_paused_guard_refuses_until_resumed() {
    let w = World::new();
    w.as_owner("set_paused", (true,)).set_paused(&true);
    assert_eq!(w.buy(1), Decision::Refused(Why::Paused));
    w.as_owner("set_paused", (false,)).set_paused(&false);
    assert_eq!(w.buy(1), Decision::Held(1));
}

#[test]
fn the_first_failed_check_is_the_reason_given() {
    let w = World::new();
    w.strike();
    // Red, over every cap.
    assert_eq!(w.buy(1_000), Decision::Refused(Why::SellerRed));
    w.as_owner("set_paused", (true,)).set_paused(&true);
    assert_eq!(w.buy(1_000), Decision::Refused(Why::Paused));
}

#[test]
fn zero_and_negative_amounts_are_errors() {
    let w = World::new();
    w.deliveries(5);
    let bad = Err(Ok(GuardError::BadAmount));
    let (s, t) = (&w.seller, &w.token);
    for amount in [0, -1, i128::MIN] {
        assert_eq!(w.client().try_preview(s, t, &amount), bad);
        w.sign_buy(&w.agent, amount);
        assert_eq!(w.client().try_buy(s, t, &amount, &w.rules(), &60, &60), bad);
        w.sign_instant(&w.agent, amount);
        assert_eq!(w.client().try_pay_instant(s, t, &amount), bad);
        assert_eq!(
            w.as_owner("withdraw", (t, amount)).try_withdraw(t, &amount),
            Err(Ok(GuardError::BadAmount))
        );
    }
}

// ---- Who may do what ----

#[test]
fn only_the_agent_can_spend() {
    let w = World::new();
    w.deliveries(5);
    let (s, t) = (&w.seller, &w.token);
    for signer in [&w.owner, &w.seller] {
        w.sign_buy(signer, 5);
        assert!(w.client().try_buy(s, t, &5, &w.rules(), &60, &60).is_err());
        w.sign_instant(signer, 5);
        assert!(w.client().try_pay_instant(s, t, &5).is_err());
    }
    assert_eq!(w.balance(&w.guard), FUNDS);
}

#[test]
fn only_the_owner_can_change_settings_or_withdraw() {
    let w = World::new();
    let c = w.client();
    let generous = Caps {
        per_order: FUNDS,
        ..caps()
    };
    let list = vec![&w.env, w.agent.clone()];
    for signer in [&w.agent, &w.seller] {
        w.sign(signer, &w.guard, "set_caps", (&generous,).into_val(&w.env));
        assert!(c.try_set_caps(&generous).is_err());
        w.sign(signer, &w.guard, "set_reporters", (&list,).into_val(&w.env));
        assert!(c.try_set_reporters(&list).is_err());
        w.sign(signer, &w.guard, "set_agent", (signer,).into_val(&w.env));
        assert!(c.try_set_agent(signer).is_err());
        w.sign(signer, &w.guard, "set_paused", (true,).into_val(&w.env));
        assert!(c.try_set_paused(&true).is_err());
        let args = (&w.token, 1i128).into_val(&w.env);
        w.sign(signer, &w.guard, "withdraw", args);
        assert!(c.try_withdraw(&w.token, &1).is_err());
    }
    // Nothing changed.
    assert_eq!(w.buy(21), Decision::Refused(Why::OverSellerCap));
    assert_eq!(w.buy(20), Decision::Held(1));
}

#[test]
fn owner_settings_take_effect() {
    let w = World::new();
    let bigger = Caps {
        new_seller: 60,
        ..caps()
    };
    w.as_owner("set_caps", (&bigger,)).set_caps(&bigger);
    assert_eq!(w.buy(60), Decision::Held(1));

    w.strike();
    assert_eq!(w.buy(1), Decision::Refused(Why::SellerRed));
    // Stop trusting the reporter that struck this seller.
    let only_escrow = vec![&w.env, w.escrow.clone()];
    w.as_owner("set_reporters", (&only_escrow,))
        .set_reporters(&only_escrow);
    assert_eq!(w.buy(1), Decision::Held(2));

    let mut w = w;
    let old_agent = w.agent.clone();
    w.agent = Address::generate(&w.env);
    w.as_owner("set_agent", (&w.agent,)).set_agent(&w.agent);
    w.sign_buy(&old_agent, 1);
    assert!(w
        .client()
        .try_buy(&w.seller, &w.token, &1, &w.rules(), &60, &60)
        .is_err());
    assert_eq!(w.buy(1), Decision::Held(3));
}

#[test]
fn owner_can_withdraw_while_paused() {
    let w = World::new();
    w.as_owner("set_paused", (true,)).set_paused(&true);
    w.as_owner("withdraw", (&w.token, FUNDS))
        .withdraw(&w.token, &FUNDS);
    assert_eq!((w.balance(&w.owner), w.balance(&w.guard)), (FUNDS, 0));
}

#[test]
fn bad_settings_are_rejected() {
    let w = World::new();
    let negative = Caps {
        instant: -1,
        ..caps()
    };
    assert_eq!(
        w.as_owner("set_caps", (&negative,)).try_set_caps(&negative),
        Err(Ok(GuardError::BadCaps))
    );
    let mut six = Vec::new(&w.env);
    for _ in 0..6 {
        six.push_back(Address::generate(&w.env));
    }
    for list in [Vec::new(&w.env), six] {
        assert_eq!(
            w.as_owner("set_reporters", (&list,))
                .try_set_reporters(&list),
            Err(Ok(GuardError::BadReporters))
        );
    }
}

#[test]
#[should_panic(expected = "Error(Contract, #3)")]
fn a_guard_cannot_be_created_without_reporters() {
    let env = Env::default();
    let a = Address::generate(&env);
    let nobody: Vec<Address> = Vec::new(&env);
    env.register(
        Guard,
        (&a, &a, &a, &a, &a, nobody, LevelPolicy::default(), caps()),
    );
}

// ---- Failing safe ----

#[test]
fn nothing_is_bought_when_the_alarm_cannot_be_read() {
    let w = World::new();
    let nobody = Address::generate(&w.env);
    let guard = w.env.register(
        Guard,
        (
            &w.owner,
            &w.agent,
            &nobody,
            &w.escrow,
            &w.token,
            vec![&w.env, w.escrow.clone()],
            LevelPolicy::default(),
            caps(),
        ),
    );
    let (s, t) = (&w.seller, &w.token);
    let args = (s, t, 1i128, w.rules(), 60u64, 60u64).into_val(&w.env);
    w.sign(&w.agent, &guard, "buy", args);
    let result = GuardClient::new(&w.env, &guard).try_buy(s, t, &1, &w.rules(), &60, &60);
    // A failed alarm call, not a refusal and not a missing signature.
    assert!(result.is_err());
    assert_eq!(w.balance(&w.escrow), 0);
}

// ---- One token only ----

#[test]
fn any_other_token_is_refused_with_an_event_and_no_money_moves() {
    let w = World::new();
    // Green, small and affordable, so only the token can be the reason.
    w.deliveries(5);
    let issuer = Address::generate(&w.env);
    let other = w
        .env
        .register_stellar_asset_contract_v2(issuer.clone())
        .address();
    w.sign(
        &issuer,
        &other,
        "mint",
        (&w.guard, 100i128).into_val(&w.env),
    );
    StellarAssetClient::new(&w.env, &other).mint(&w.guard, &100);

    let (s, no) = (&w.seller, Decision::Refused(Why::WrongToken));
    let proof = std::vec![Refused {
        seller: s.clone(),
        token: other.clone(),
        amount: 5,
        why: Why::WrongToken,
    }
    .to_xdr(&w.env, &w.guard)];
    assert_eq!(w.client().preview(s, &other, &5), no);

    let args = (s, &other, 5i128, w.rules(), 60u64, 60u64).into_val(&w.env);
    w.sign(&w.agent, &w.guard, "buy", args);
    assert_eq!(w.client().buy(s, &other, &5, &w.rules(), &60, &60), no);
    assert_eq!(w.env.events().all(), proof);

    let args = (s, &other, 5i128).into_val(&w.env);
    w.sign(&w.agent, &w.guard, "pay_instant", args);
    assert_eq!(w.client().pay_instant(s, &other, &5), no);
    assert_eq!(w.env.events().all(), proof);

    let other_balance = |of: &Address| TokenClient::new(&w.env, &other).balance(of);
    assert_eq!((other_balance(&w.guard), other_balance(s)), (100, 0));

    // It used no budget: the whole daily cap of 250 is still there.
    for (id, amount) in [(1, 100), (2, 100), (3, 50)] {
        assert_eq!(w.buy(amount), Decision::Held(id));
    }

    // The owner can still get the other token out.
    w.as_owner("withdraw", (&other, 100i128))
        .withdraw(&other, &100);
    assert_eq!(other_balance(&w.owner), 100);
}

/// A "token" chosen by a tricked agent. Any call to it fails the test.
#[contract]
struct HostileToken;

#[contractimpl]
impl HostileToken {
    pub fn balance(_env: Env, _id: Address) -> i128 {
        panic!("the guard called an unknown token")
    }

    pub fn transfer(_env: Env, _from: Address, _to: Address, _amount: i128) {
        panic!("the guard called an unknown token")
    }
}

#[test]
fn a_fake_tokens_code_never_runs() {
    let w = World::new();
    w.deliveries(5);
    let fake = w.env.register(HostileToken, ());
    let (s, no) = (&w.seller, Decision::Refused(Why::WrongToken));

    let args = (s, &fake, 5i128, w.rules(), 60u64, 60u64).into_val(&w.env);
    w.sign(&w.agent, &w.guard, "buy", args);
    assert_eq!(w.client().buy(s, &fake, &5, &w.rules(), &60, &60), no);
    let args = (s, &fake, 5i128).into_val(&w.env);
    w.sign(&w.agent, &w.guard, "pay_instant", args);
    assert_eq!(w.client().pay_instant(s, &fake, &5), no);
    assert_eq!(w.balance(&w.guard), FUNDS);
}

#[test]
fn the_agent_does_not_pay_to_keep_the_guard_alive() {
    let w = World::new();
    let life = || {
        w.env
            .as_contract(&w.guard, || w.env.storage().instance().get_ttl())
    };
    let before = life();
    w.buy(1);
    assert_eq!(life(), before);
}

/// If nobody extends a guard, the network restores it for whoever uses it next.
#[test]
fn an_archived_guard_keeps_its_money_settings_and_daily_budget() {
    let w = World::new();
    w.buy(20);
    let ledger = w.env.ledger();
    ledger.set_sequence_number(ledger.sequence() + 2_000_000);
    assert_eq!(w.balance(&w.guard), FUNDS - 20);
    let tighter = Caps {
        per_day: 30,
        ..caps()
    };
    w.as_owner("set_caps", (&tighter,)).set_caps(&tighter);
    assert_eq!(w.buy(11), Decision::Refused(Why::OverDailyCap));
    assert_eq!(w.buy(10), Decision::Held(2));
}
