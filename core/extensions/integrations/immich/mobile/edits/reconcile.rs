// Inputs are stable fingerprints of the shared part of a sidecar. A missing
// baseline gives no evidence that two nonempty projects share a history.
#[derive(Debug, PartialEq, Eq)]
pub enum Decision {
    Agreed,
    Pull,
    Push,
    Compare,
    Independent,
}

pub fn decide(base: Option<&str>, local: &str, remote: &str, blank: &str) -> Decision {
    if local == remote {
        Decision::Agreed
    } else if local == base.unwrap_or(blank) {
        Decision::Pull
    } else if remote == base.unwrap_or(blank) {
        Decision::Push
    } else if base.is_some() {
        Decision::Compare
    } else {
        Decision::Independent
    }
}
