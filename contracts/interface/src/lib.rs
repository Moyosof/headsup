#![no_std]
//! Types and call signatures shared by the Heads Up contracts.
//!
//! The contracts call each other through the clients generated here, so none of them has to link
//! another contract's code into its own wasm. The contracts also implement these traits, which
//! makes the compiler check that callers and contracts agree.

// `open` takes every term of the order, and the generated clients repeat its signature.
#![allow(clippy::too_many_arguments)]

pub mod alarm;
pub mod escrow;

/// Storage is paid for in ledgers, but deadlines are in seconds. Ledgers close about every 5
/// seconds. Assuming 3 keeps storage alive long enough even if the network speeds up.
const FASTEST_LEDGER_SECS: u64 = 3;

/// Extra life for every order and strike record, so that a late call still finds it.
const SAFETY_MARGIN_SECS: u64 = 24 * 60 * 60;

/// How many ledgers to keep an entry that is needed for `secs` more seconds.
pub fn ledgers_to_keep(secs: u64) -> u32 {
    let ledgers = secs
        .saturating_add(SAFETY_MARGIN_SECS)
        .div_ceil(FASTEST_LEDGER_SECS);
    u32::try_from(ledgers).unwrap_or(u32::MAX)
}
