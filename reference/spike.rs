#![no_std]
// Spike: guard -> escrow -> token nested auth, escrow -> alarm invoker auth, refusal recorded without revert.
pub mod alarm {
  use soroban_sdk::*;
  #[contracttype] #[derive(Clone,Debug,PartialEq)]
  pub struct Strike { pub order_id:u64, pub buyer:Address, pub at:u64 }
  #[contract] pub struct Alarm;
  #[contractimpl] impl Alarm {
    pub fn record_strike(e:Env, reporter:Address, seller:Address, buyer:Address, order_id:u64){
      reporter.require_auth();
      let k=(reporter,seller);
      let mut v:Vec<Strike>=e.storage().persistent().get(&k).unwrap_or(Vec::new(&e));
      v.push_back(Strike{order_id,buyer,at:e.ledger().timestamp()});
      e.storage().persistent().set(&k,&v);
    }
    pub fn strikes(e:Env, reporter:Address, seller:Address)->u32{
      let v:Vec<Strike>=e.storage().persistent().get(&(reporter,seller)).unwrap_or(Vec::new(&e)); v.len()
    }
  }
}
pub mod escrow {
  use soroban_sdk::*; use crate::alarm::AlarmClient;
  #[contracttype] #[derive(Clone,Debug,PartialEq)]
  pub enum Field { Int(i128), Text(String), Blob(Bytes) }
  #[contracttype] #[derive(Clone,Debug,PartialEq)]
  pub enum Kind { Int, Text, Blob, Time }
  #[contracttype] #[derive(Clone,Debug,PartialEq)]
  pub struct Rule { pub name:Symbol, pub kind:Kind, pub min:i128, pub max:i128 }
  #[contracttype] #[derive(Clone,Debug,PartialEq)]
  pub enum State { Open, Accepted, Delivered, Failed }
  #[contracttype] #[derive(Clone,Debug,PartialEq)]
  pub struct Order { pub buyer:Address, pub seller:Address, pub token:Address, pub amount:i128, pub rules:Vec<Rule>, pub due:u64, pub state:State, pub bad:u32 }
  #[contract] pub struct Escrow;
  #[contractimpl] impl Escrow {
    pub fn __constructor(e:Env, alarm:Address){ e.storage().instance().set(&symbol_short!("alarm"),&alarm); }
    pub fn open(e:Env,buyer:Address,seller:Address,token:Address,amount:i128,rules:Vec<Rule>)->u64{
      buyer.require_auth();
      let id:u64=e.storage().instance().get(&symbol_short!("n")).unwrap_or(0)+1;
      e.storage().instance().set(&symbol_short!("n"),&id);
      e.storage().persistent().set(&id,&Order{buyer:buyer.clone(),seller,token:token.clone(),amount,rules,due:0,state:State::Open,bad:0});
      token::TokenClient::new(&e,&token).transfer(&buyer,&e.current_contract_address(),&amount); id
    }
    pub fn accept(e:Env,id:u64){ let mut o:Order=e.storage().persistent().get(&id).unwrap(); o.seller.require_auth(); assert!(o.state==State::Open); o.state=State::Accepted; o.due=e.ledger().timestamp()+60; e.storage().persistent().set(&id,&o); }
    pub fn deliver(e:Env,id:u64,rec:Map<Symbol,Field>)->bool{
      let mut o:Order=e.storage().persistent().get(&id).unwrap(); o.seller.require_auth(); assert!(o.state==State::Accepted && e.ledger().timestamp()<=o.due);
      let now=e.ledger().timestamp() as i128;
      let ok=o.rules.iter().all(|r| match (r.kind.clone(),rec.get(r.name.clone())) {
        (Kind::Int,Some(Field::Int(v)))=>v>=r.min&&v<=r.max,
        (Kind::Time,Some(Field::Int(v)))=>v<=now&&now-v<=r.max,
        (Kind::Text,Some(Field::Text(s)))=>(s.len() as i128)>=r.min&&(s.len() as i128)<=r.max,
        (Kind::Blob,Some(Field::Blob(s)))=>(s.len() as i128)>=r.min&&(s.len() as i128)<=r.max, _=>false});
      if ok {o.state=State::Delivered} else {o.bad+=1}
      e.storage().persistent().set(&id,&o);
      if ok {token::TokenClient::new(&e,&o.token).transfer(&e.current_contract_address(),&o.seller,&o.amount);} ok
    }
    pub fn expire(e:Env,id:u64)->bool{
      let mut o:Order=e.storage().persistent().get(&id).unwrap(); assert!(o.state==State::Accepted && e.ledger().timestamp()>o.due);
      o.state=State::Failed; e.storage().persistent().set(&id,&o);
      let me=e.current_contract_address();
      token::TokenClient::new(&e,&o.token).transfer(&me,&o.buyer,&o.amount);
      let a:Address=e.storage().instance().get(&symbol_short!("alarm")).unwrap();
      matches!(AlarmClient::new(&e,&a).try_record_strike(&me,&o.seller,&o.buyer,&id),Ok(Ok(_)))
    }
  }
}
pub mod guard {
  use soroban_sdk::{*,auth::{ContractContext,InvokerContractAuthEntry,SubContractInvocation}}; use crate::{alarm::AlarmClient,escrow::{EscrowClient,Rule}};
  #[contracttype] #[derive(Clone,Debug,PartialEq)]
  pub enum Decision { Held(u64), Refused(u32) }
  #[contract] pub struct Guard;
  #[contractimpl] impl Guard {
    pub fn __constructor(e:Env, agent:Address, alarm:Address, escrow:Address, authorize:bool){ e.storage().instance().set(&symbol_short!("c"),&(agent,alarm,escrow,authorize)); }
    pub fn buy(e:Env,seller:Address,token:Address,amount:i128,rules:Vec<Rule>)->Decision{
      let (agent,alarm,escrow,authorize):(Address,Address,Address,bool)=e.storage().instance().get(&symbol_short!("c")).unwrap(); agent.require_auth();
      if AlarmClient::new(&e,&alarm).strikes(&escrow,&seller)>0 { return Decision::Refused(1) }
      let me=e.current_contract_address();
      if authorize { e.authorize_as_current_contract(vec![&e,InvokerContractAuthEntry::Contract(SubContractInvocation{context:ContractContext{contract:token.clone(),fn_name:symbol_short!("transfer"),args:(me.clone(),escrow.clone(),amount).into_val(&e)},sub_invocations:vec![&e]})]); }
      Decision::Held(EscrowClient::new(&e,&escrow).open(&me,&seller,&token,&amount,&rules))
    }
  }
}
#[cfg(test)] mod test {
  extern crate std;
  use soroban_sdk::{*,testutils::{Address as _,Ledger,MockAuth,MockAuthInvoke}}; use crate::{alarm::*,escrow::*,guard::*};
  fn rules(e:&Env)->Vec<Rule>{vec![e,Rule{name:symbol_short!("price"),kind:Kind::Int,min:1,max:1_000_000},Rule{name:symbol_short!("at"),kind:Kind::Time,min:0,max:300}]}
  fn run(authorize:bool){
    let e=Env::default(); e.ledger().set_timestamp(1000);
    let (issuer,scam,a1,a2)=(Address::generate(&e),Address::generate(&e),Address::generate(&e),Address::generate(&e));
    let t=e.register_stellar_asset_contract_v2(issuer.clone()).address();
    let alarm=e.register(Alarm,()); let esc=e.register(Escrow,(alarm.clone(),));
    let g1=e.register(Guard,(a1.clone(),alarm.clone(),esc.clone(),authorize)); let g2=e.register(Guard,(a2.clone(),alarm.clone(),esc.clone(),authorize));
    let tk=token::TokenClient::new(&e,&t);
    for g in [&g1,&g2]{ token::StellarAssetClient::new(&e,&t).mock_auths(&[MockAuth{address:&issuer,invoke:&MockAuthInvoke{contract:&t,fn_name:"mint",args:(g.clone(),100i128).into_val(&e),sub_invokes:&[]}}]).mint(g,&100); }
    let buy=|a:&Address,g:&Address| GuardClient::new(&e,g).mock_auths(&[MockAuth{address:a,invoke:&MockAuthInvoke{contract:g,fn_name:"buy",args:(scam.clone(),t.clone(),10i128,rules(&e)).into_val(&e),sub_invokes:&[]}}]).buy(&scam,&t,&10,&rules(&e));
    assert_eq!(buy(&a1,&g1),Decision::Held(1)); assert_eq!(tk.balance(&g1),90);
    let ec=EscrowClient::new(&e,&esc);
    ec.mock_auths(&[MockAuth{address:&scam,invoke:&MockAuthInvoke{contract:&esc,fn_name:"accept",args:(1u64,).into_val(&e),sub_invokes:&[]}}]).accept(&1);
    let junk:Map<Symbol,Field>=map![&e,(symbol_short!("price"),Field::Int(0)),(symbol_short!("at"),Field::Int(1000))];
    assert!(!ec.mock_auths(&[MockAuth{address:&scam,invoke:&MockAuthInvoke{contract:&esc,fn_name:"deliver",args:(1u64,junk.clone()).into_val(&e),sub_invokes:&[]}}]).deliver(&1,&junk));
    e.ledger().set_timestamp(2000); e.set_auths(&[]);
    assert!(ec.expire(&1)); assert_eq!(tk.balance(&g1),100); assert_eq!(tk.balance(&scam),0);
    assert_eq!(buy(&a2,&g2),Decision::Refused(1)); assert_eq!(tk.balance(&g2),100);
    // outsider cannot forge a strike as the escrow
    e.set_auths(&[]); assert!(AlarmClient::new(&e,&alarm).try_record_strike(&esc,&a1,&a2,&9).is_err());
  }
  #[test] fn scammer_blocked_for_second_agent(){ run(true) }
  #[test] #[should_panic] fn fails_without_authorize_as_current_contract(){ run(false) }
}
