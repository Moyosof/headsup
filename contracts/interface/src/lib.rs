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
