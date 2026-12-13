//! QUMINT token rules with no accounts involved, so they can be unit-tested anywhere.
//!
//! - Seal Vault: QUMINT locked under a seal. Locks only ever get longer.
//! - Fee waiver: a vault holding enough QUMINT (for at least `WAIVER_DELAY_SECS`)
//!   lowers its owner's platform fee on mints and resales.

use crate::rules::{BPS, MAX_FEE_BPS};
use wm_msg::{VaultAction, VaultMessage, SEAL_LEN, SIGNATURE_LEN};

/// Longest lock: one year from now.
pub const MAX_LOCK_SECS: i64 = 365 * 86_400;
/// Deposits count toward the fee waiver only after sitting in the vault this long,
/// so nobody can borrow QUMINT, mint fee-free and hand it back minutes later.
#[cfg(not(feature = "devnet-short-delay"))]
pub const WAIVER_DELAY_SECS: i64 = 86_400;
/// Devnet rehearsal builds only (`--features devnet-short-delay`), so the prover can see a waiver.
#[cfg(feature = "devnet-short-delay")]
pub const WAIVER_DELAY_SECS: i64 = 30;
/// Number of fee waiver tiers.
pub const WAIVER_TIERS: usize = 2;

/// Vault at least `min_amount` (raw token units) and pay `fee_bps` instead of the
/// platform fee. `min_amount == 0` turns a tier off.
#[derive(anchor_lang::AnchorSerialize, anchor_lang::AnchorDeserialize, anchor_lang::InitSpace,
         Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct WaiverTier {
    pub min_amount: u64,
    pub fee_bps: u16,
}

/// Tiers must rise in amount and fall in fee, and never exceed the fee cap.
pub fn tiers_are_valid(tiers: &[WaiverTier; WAIVER_TIERS]) -> bool {
    let mut last_min = 0u64;
    let mut last_fee = MAX_FEE_BPS;
    for t in tiers.iter().filter(|t| t.min_amount > 0) {
        if t.min_amount <= last_min || t.fee_bps > last_fee {
            return false;
        }
        last_min = t.min_amount;
        last_fee = t.fee_bps;
    }
    true
}

/// The fee a wallet pays: the best tier its vaulted amount reaches, never more than `base_bps`.
pub fn waived_fee_bps(base_bps: u16, vaulted: u64, tiers: &[WaiverTier; WAIVER_TIERS]) -> u16 {
    let mut fee = base_bps;
    for t in tiers {
        if t.min_amount > 0 && vaulted >= t.min_amount {
            fee = fee.min(t.fee_bps);
        }
    }
    fee
}

/// How much of a vault counts for the waiver right now.
/// `settled` has been in the vault long enough; `pending` arrived at `pending_since`.
pub fn counted_amount(settled: u64, pending: u64, pending_since: i64, now: i64) -> u64 {
    if now >= pending_since.saturating_add(WAIVER_DELAY_SECS) {
        settled.saturating_add(pending)
    } else {
        settled
    }
}

/// Book a deposit: matured pending tokens settle first, then the new tokens start their wait.
/// Returns (settled, pending, pending_since).
pub fn book_deposit(settled: u64, pending: u64, pending_since: i64, now: i64, amount: u64) -> Option<(u64, u64, i64)> {
    let (s, p) = if now >= pending_since.saturating_add(WAIVER_DELAY_SECS) {
        (settled.checked_add(pending)?, 0)
    } else {
        (settled, pending)
    };
    Some((s, p.checked_add(amount)?, now))
}

/// Book a withdrawal: take from not-yet-counted tokens first. Returns (settled, pending).
pub fn book_withdraw(settled: u64, pending: u64, amount: u64) -> Option<(u64, u64)> {
    if amount <= pending {
        return Some((settled, pending - amount));
    }
    Some((settled.checked_sub(amount - pending)?, 0))
}

/// The vault moves to a new owner wallet: everything in it starts the waiver wait again.
/// Returns (settled, pending, pending_since).
pub fn rehome(settled: u64, pending: u64, now: i64) -> (u64, u64, i64) {
    (0, settled.saturating_add(pending), now)
}

/// A new lock may only extend the current one, and by at most a year from now.
pub fn lock_is_valid(current_until: i64, new_until: i64, now: i64) -> bool {
    new_until >= current_until && new_until <= now.saturating_add(MAX_LOCK_SECS)
}

/// The next seal must differ from the current one; a withdrawal names a real recipient.
pub fn vault_action_is_sane(current: &[u8; SEAL_LEN], action: &VaultAction) -> bool {
    if action.next_seal() == current {
        return false;
    }
    match action {
        VaultAction::Withdraw { recipient, .. } => *recipient != [0u8; 32],
        VaultAction::SetLock { .. } => true,
    }
}

/// Verify that `seal` signed exactly this vault message.
pub fn vault_seal_signed(seal: &[u8; SEAL_LEN], msg: &VaultMessage, signature: &[u8]) -> bool {
    if signature.len() != SIGNATURE_LEN {
        return false;
    }
    let Ok(sig) = solana_winternitz::Signature::ref_from_bytes(signature) else {
        return false;
    };
    solana_winternitz::VerifyingKey::from_bytes(seal).verify(&msg.digest(), sig).is_ok()
}

/// Sanity: a waiver can never push a fee above 100%.
const _: () = assert!(MAX_FEE_BPS as u64 <= BPS);

#[cfg(test)]
mod tests {
    use super::*;
    use wm_seal::Seed;

    const T: [WaiverTier; 2] = [
        WaiverTier { min_amount: 250_000_000_000, fee_bps: 75 },
        WaiverTier { min_amount: 1_000_000_000_000, fee_bps: 0 },
    ];

    #[test]
    fn waiver_tiers() {
        assert_eq!(waived_fee_bps(150, 0, &T), 150);
        assert_eq!(waived_fee_bps(150, 249_999_999_999, &T), 150);
        assert_eq!(waived_fee_bps(150, 250_000_000_000, &T), 75);
        assert_eq!(waived_fee_bps(150, 1_000_000_000_000, &T), 0);
        // A tier never raises a fee the admin has lowered.
        assert_eq!(waived_fee_bps(50, 250_000_000_000, &T), 50);
        assert_eq!(waived_fee_bps(150, u64::MAX, &[WaiverTier::default(); 2]), 150);
    }

    #[test]
    fn tier_validation() {
        assert!(tiers_are_valid(&T));
        assert!(tiers_are_valid(&[WaiverTier::default(); 2]));
        assert!(!tiers_are_valid(&[T[1], T[0]]), "amounts must rise");
        assert!(!tiers_are_valid(&[WaiverTier { min_amount: 1, fee_bps: 10 }, WaiverTier { min_amount: 2, fee_bps: 20 }]), "fees must fall");
        assert!(!tiers_are_valid(&[WaiverTier { min_amount: 1, fee_bps: MAX_FEE_BPS + 1 }, WaiverTier::default()]));
    }

    #[test]
    fn deposits_wait_a_day_before_they_count() {
        let day = WAIVER_DELAY_SECS;
        let (s, p, since) = book_deposit(0, 0, 0, 1_000, 500).unwrap();
        assert_eq!((s, p, since), (0, 500, 1_000));
        assert_eq!(counted_amount(s, p, since, 1_000), 0);
        assert_eq!(counted_amount(s, p, since, 1_000 + day - 1), 0);
        assert_eq!(counted_amount(s, p, since, 1_000 + day), 500);
        // A top-up after the wait settles the old tokens; only the new ones wait.
        let (s, p, since) = book_deposit(s, p, since, 1_000 + day, 100).unwrap();
        assert_eq!((s, p), (500, 100));
        assert_eq!(counted_amount(s, p, since, 1_000 + day), 500);
        // A top-up before the wait restarts the wait for everything pending.
        let (s2, p2, since2) = book_deposit(0, 500, 1_000, 1_010, 100).unwrap();
        assert_eq!((s2, p2, since2), (0, 600, 1_010));
    }

    #[test]
    fn a_new_owner_waits_again() {
        let (s, p, since) = rehome(500, 100, 9_000);
        assert_eq!((s, p, since), (0, 600, 9_000));
        assert_eq!(counted_amount(s, p, since, 9_000 + WAIVER_DELAY_SECS - 1), 0);
        assert_eq!(counted_amount(s, p, since, 9_000 + WAIVER_DELAY_SECS), 600);
    }

    #[test]
    fn withdrawals_take_pending_first() {
        assert_eq!(book_withdraw(500, 100, 50), Some((500, 50)));
        assert_eq!(book_withdraw(500, 100, 300), Some((300, 0)));
        assert_eq!(book_withdraw(500, 100, 600), Some((0, 0)));
        assert_eq!(book_withdraw(500, 100, 601), None);
    }

    #[test]
    fn locks_only_grow_and_cap_at_a_year() {
        let now = 10_000;
        assert!(lock_is_valid(0, 0, now));
        assert!(lock_is_valid(0, now + 30 * 86_400, now));
        assert!(lock_is_valid(now + 5, now + 5, now));
        assert!(!lock_is_valid(now + 5, now + 4, now), "never shorter");
        assert!(lock_is_valid(0, now + MAX_LOCK_SECS, now));
        assert!(!lock_is_valid(0, now + MAX_LOCK_SECS + 1, now), "max a year ahead");
    }

    #[test]
    fn vault_signature_checks() {
        let seed = Seed::from_bytes([3; 32]);
        let vault = [5u8; 32];
        let msg = VaultMessage {
            program_id: crate::ID.to_bytes(),
            vault,
            nonce: 0,
            action: VaultAction::Withdraw { amount: 9, recipient: [1; 32], next_seal: seed.seal_key(&vault, 1) },
        };
        let sig = seed.sign_vault_unguarded(&msg).unwrap();
        let cur = seed.seal_key(&vault, 0);
        assert!(vault_seal_signed(&cur, &msg, &sig));
        assert!(!vault_seal_signed(&seed.seal_key(&vault, 1), &msg, &sig));
        let other = VaultMessage { nonce: 1, ..msg };
        assert!(!vault_seal_signed(&cur, &other, &sig));
        assert!(!vault_seal_signed(&cur, &msg, &sig[..848]));
        assert!(vault_action_is_sane(&cur, &msg.action));
        assert!(!vault_action_is_sane(&cur, &VaultAction::SetLock { lock_until: 0, next_seal: cur }));
        assert!(!vault_action_is_sane(&cur, &VaultAction::Withdraw { amount: 1, recipient: [0; 32], next_seal: [9; SEAL_LEN] }));
    }
}
