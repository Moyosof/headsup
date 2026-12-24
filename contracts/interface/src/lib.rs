#![no_std]
//! Types and call signatures shared by the Heads Up contracts.
//!
//! The contracts call each other through the clients generated here, so none of them has to link
//! another contract's code into its own wasm. The contracts also implement these traits, which
//! makes the compiler check that callers and contracts agree.

pub mod alarm;
