//! Checking terms when an order opens, and records when they are delivered.

use headsup_interface::escrow::{Delivery, EscrowError, Field, Kind, Rule};
use soroban_sdk::Vec;

const MAX_RULES: u32 = 8;
/// Shared by all Text and Blob fields of one record. Delivered records are published in an event,
/// and an event over the network's size limit would stop an honest seller delivering at all.
const MAX_RECORD_BYTES: i128 = 2048;

pub fn check_terms(rules: &Vec<Rule>) -> Result<(), EscrowError> {
    if rules.is_empty() || rules.len() > MAX_RULES {
        return Err(EscrowError::BadRules);
    }
    let mut bytes = 0;
    for (i, rule) in rules.iter().enumerate() {
        let duplicate = rules.iter().take(i).any(|r| r.name == rule.name);
        let sound = match rule.kind {
            Kind::Int => rule.min <= rule.max,
            Kind::Time => rule.min == 0 && rule.max >= 0,
            Kind::Text | Kind::Blob => {
                0 <= rule.min && rule.min <= rule.max && rule.max <= MAX_RECORD_BYTES
            }
        };
        if duplicate || !sound {
            return Err(EscrowError::BadRules);
        }
        if matches!(rule.kind, Kind::Text | Kind::Blob) {
            bytes += rule.max;
        }
    }
    if bytes > MAX_RECORD_BYTES {
        return Err(EscrowError::BadRules);
    }
    Ok(())
}

/// True when the record has exactly the fields in the rules and each one passes.
pub fn is_valid(rules: &Vec<Rule>, record: &Delivery, now: u64) -> bool {
    // Rule names are unique, so equal sizes plus every rule matched means there are no extras.
    record.len() == rules.len() && rules.iter().all(|rule| {
        // `try_get` treats a value that is not a `Field` as a bad delivery, not a crash.
        matches!(record.try_get(rule.name.clone()), Ok(Some(field)) if passes(&rule, &field, now))
    })
}

fn passes(rule: &Rule, field: &Field, now: u64) -> bool {
    let within = |v: i128| rule.min <= v && v <= rule.max;
    match (rule.kind, field) {
        (Kind::Int, Field::Int(v)) => within(*v),
        (Kind::Text, Field::Text(s)) => within(s.len().into()),
        (Kind::Blob, Field::Blob(b)) => within(b.len().into()),
        // `now - max` cannot overflow because both are at least 0. `now - v` could.
        (Kind::Time, Field::Int(v)) => *v <= i128::from(now) && *v >= i128::from(now) - rule.max,
        _ => false,
    }
}
