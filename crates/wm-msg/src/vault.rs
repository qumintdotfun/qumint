//! # Seal Vault messages: the exact bytes a vault seal signs
//!
//! A Seal Vault holds QUMINT (an SPL token) under a seal, the same way a sealed
//! NFT is held. The vault's own address plays the role of the "asset", so the
//! key that guards vault `v` at nonce `n` is `seal_key(v, n)`, and the spend
//! rule (one message per seal key, ever) is unchanged.
//!
//! Vault messages use their own domain tag, so a vault signature can never be
//! read as an NFT action, and the reverse.
//!
//! ## Layout (version 1), all integers little-endian
//!
//! | Offset | Size | Field                                   |
//! |-------:|-----:|-----------------------------------------|
//! | 0      | 16   | domain tag `b"QUMINT/VAULT/v1/"`        |
//! | 16     | 32   | program id                              |
//! | 48     | 32   | vault (the Vault PDA address)           |
//! | 80     | 8    | nonce (u64): which seal is signing      |
//! | 88     | 1    | action tag                              |
//! | 89     | ..   | action fields (see [`VaultAction`])     |
//!
//! Tag 1, **Withdraw**: `amount` (u64, 8) ‖ `recipient` (32) ‖ `next_seal` (41). 170 bytes.
//! Tokens go to `recipient`'s token account and `recipient` becomes the vault's
//! owner wallet (amount 0 = only change the owner wallet, e.g. after a drain).
//!
//! Tag 2, **SetLock**: `lock_until` (i64, 8) ‖ `next_seal` (41). 138 bytes.
//! Locks can only be extended, never shortened (the program enforces it).
//!
//! The seal signs `sha256(message)`.

use crate::{Reader, Seal, SEAL_LEN};

/// Vault domain tag. Distinct from the NFT tag, so signatures never cross over.
pub const VAULT_DOMAIN: &[u8; 16] = b"QUMINT/VAULT/v1/";
pub const VAULT_HEADER_LEN: usize = 16 + 32 + 32 + 8 + 1;
pub const VAULT_MAX_MESSAGE_LEN: usize = VAULT_HEADER_LEN + 8 + 32 + SEAL_LEN;

pub const VTAG_WITHDRAW: u8 = 1;
pub const VTAG_SET_LOCK: u8 = 2;

/// What a vault seal authorizes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VaultAction {
    Withdraw {
        amount: u64,
        recipient: [u8; 32],
        next_seal: Seal,
    },
    SetLock {
        lock_until: i64,
        next_seal: Seal,
    },
}

impl VaultAction {
    pub const fn tag(&self) -> u8 {
        match self {
            VaultAction::Withdraw { .. } => VTAG_WITHDRAW,
            VaultAction::SetLock { .. } => VTAG_SET_LOCK,
        }
    }
    pub const fn next_seal(&self) -> &Seal {
        match self {
            VaultAction::Withdraw { next_seal, .. } => next_seal,
            VaultAction::SetLock { next_seal, .. } => next_seal,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct VaultMessage {
    pub program_id: [u8; 32],
    pub vault: [u8; 32],
    pub nonce: u64,
    pub action: VaultAction,
}

impl VaultMessage {
    pub fn encode(&self, out: &mut [u8; VAULT_MAX_MESSAGE_LEN]) -> usize {
        let mut pos = 0;
        let mut put = |b: &[u8]| {
            out[pos..pos + b.len()].copy_from_slice(b);
            pos += b.len();
        };
        put(VAULT_DOMAIN);
        put(&self.program_id);
        put(&self.vault);
        put(&self.nonce.to_le_bytes());
        put(&[self.action.tag()]);
        match &self.action {
            VaultAction::Withdraw { amount, recipient, next_seal } => {
                put(&amount.to_le_bytes());
                put(recipient);
                put(next_seal);
            }
            VaultAction::SetLock { lock_until, next_seal } => {
                put(&lock_until.to_le_bytes());
                put(next_seal);
            }
        }
        pos
    }

    /// The 32-byte digest a vault seal signs: `sha256(encode())`.
    pub fn digest(&self) -> [u8; 32] {
        let mut buf = [0u8; VAULT_MAX_MESSAGE_LEN];
        let len = self.encode(&mut buf);
        solana_sha256_hasher::hash(&buf[..len]).to_bytes()
    }

    pub fn decode(bytes: &[u8]) -> Option<Self> {
        let mut r = Reader { buf: bytes, pos: 0 };
        if r.take::<16>()? != *VAULT_DOMAIN {
            return None;
        }
        let program_id = r.take::<32>()?;
        let vault = r.take::<32>()?;
        let nonce = u64::from_le_bytes(r.take::<8>()?);
        let action = match r.take::<1>()?[0] {
            VTAG_WITHDRAW => VaultAction::Withdraw {
                amount: u64::from_le_bytes(r.take::<8>()?),
                recipient: r.take::<32>()?,
                next_seal: r.take::<SEAL_LEN>()?,
            },
            VTAG_SET_LOCK => VaultAction::SetLock {
                lock_until: i64::from_le_bytes(r.take::<8>()?),
                next_seal: r.take::<SEAL_LEN>()?,
            },
            _ => return None,
        };
        if r.pos != bytes.len() {
            return None;
        }
        Some(Self { program_id, vault, nonce, action })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Action, SealMessage};

    fn w() -> VaultMessage {
        VaultMessage {
            program_id: [7; 32],
            vault: [9; 32],
            nonce: 3,
            action: VaultAction::Withdraw { amount: 1_000_000, recipient: [1; 32], next_seal: [2; SEAL_LEN] },
        }
    }

    #[test]
    fn withdraw_layout_is_exact() {
        let m = w();
        let mut b = [0u8; VAULT_MAX_MESSAGE_LEN];
        let n = m.encode(&mut b);
        assert_eq!(n, 170);
        assert_eq!(&b[..16], VAULT_DOMAIN);
        assert_eq!(&b[16..48], &[7; 32]);
        assert_eq!(&b[48..80], &[9; 32]);
        assert_eq!(&b[80..88], &3u64.to_le_bytes());
        assert_eq!(b[88], VTAG_WITHDRAW);
        assert_eq!(&b[89..97], &1_000_000u64.to_le_bytes());
        assert_eq!(&b[97..129], &[1; 32]);
        assert_eq!(&b[129..170], &[2; SEAL_LEN]);
        assert_eq!(VaultMessage::decode(&b[..n]), Some(m));
    }

    #[test]
    fn set_lock_layout_is_exact() {
        let m = VaultMessage { action: VaultAction::SetLock { lock_until: 1_800_000_000, next_seal: [4; SEAL_LEN] }, ..w() };
        let mut b = [0u8; VAULT_MAX_MESSAGE_LEN];
        let n = m.encode(&mut b);
        assert_eq!(n, 138);
        assert_eq!(b[88], VTAG_SET_LOCK);
        assert_eq!(&b[89..97], &1_800_000_000i64.to_le_bytes());
        assert_eq!(VaultMessage::decode(&b[..n]), Some(m));
    }

    #[test]
    fn every_field_changes_the_digest() {
        let base = w().digest();
        assert_ne!(VaultMessage { nonce: 4, ..w() }.digest(), base);
        assert_ne!(VaultMessage { vault: [8; 32], ..w() }.digest(), base);
        assert_ne!(VaultMessage { program_id: [6; 32], ..w() }.digest(), base);
        assert_ne!(
            VaultMessage { action: VaultAction::Withdraw { amount: 1, recipient: [1; 32], next_seal: [2; SEAL_LEN] }, ..w() }.digest(),
            base
        );
    }

    #[test]
    fn never_collides_with_nft_messages() {
        // Same program, address, nonce and a 32-byte + 41-byte payload: different domain, different digest.
        let nft = SealMessage {
            program_id: [7; 32],
            asset: [9; 32],
            nonce: 3,
            action: Action::Transfer { new_owner: [1; 32], next_seal: [2; SEAL_LEN] },
        };
        assert_ne!(nft.digest(), w().digest());
        let mut b = [0u8; VAULT_MAX_MESSAGE_LEN];
        let n = w().encode(&mut b);
        assert!(SealMessage::decode(&b[..n]).is_none());
    }

    #[test]
    fn rejects_junk() {
        let mut b = [0u8; VAULT_MAX_MESSAGE_LEN];
        let n = w().encode(&mut b);
        assert!(VaultMessage::decode(&b[..n - 1]).is_none());
        let mut bad = b;
        bad[88] = 9;
        assert!(VaultMessage::decode(&bad[..n]).is_none());
        let mut bad = b;
        bad[0] = b'X';
        assert!(VaultMessage::decode(&bad[..n]).is_none());
    }
}
