//! # wm-msg: the exact bytes a Wintermint seal signs
//!
//! Every seal key signs exactly one message, ever. This crate defines that
//! message byte for byte, so the on-chain program and every client (CLI,
//! website) build identical bytes and therefore identical digests.
//!
//! ## Layout (version 1), all integers little-endian
//!
//! | Offset | Size | Field                                   |
//! |-------:|-----:|-----------------------------------------|
//! | 0      | 18   | domain tag `b"WINTERMINT/SEAL/v1"`      |
//! | 18     | 32   | program id                              |
//! | 50     | 32   | asset (Metaplex Core asset address)     |
//! | 82     | 8    | nonce (u64): which seal is signing      |
//! | 90     | 1    | action tag                              |
//! | 91     | ..   | action fields (see [`Action`])          |
//!
//! Action tag 1, **Transfer**: `new_owner` (32) ‖ `next_seal` (41). Total 164 bytes.
//! Action tag 2, **List**: `price_lamports` (u64, 8) ‖ `fallback_seal` (41). Total 140 bytes.
//!
//! The seal signs `sha256(message)`.
//!
//! Binding the domain tag, program id, asset and nonce means a signature can
//! never be replayed on another program, another asset, or another seal.
#![no_std]

/// sha256 of `data` (shared so every client hashes the same way).
pub fn sha256(data: &[u8]) -> [u8; 32] {
    solana_sha256_hasher::hash(data).to_bytes()
}

pub mod vault;
pub use vault::{VaultAction, VaultMessage};

/// Version-1 domain tag. Changing any byte of the format means a new tag.
pub const DOMAIN: &[u8; 18] = b"WINTERMINT/SEAL/v1";
/// Length of a seal public key (solana-winternitz 0.3 `VerifyingKey`).
pub const SEAL_LEN: usize = 41;
/// Length of a seal signature (solana-winternitz 0.3 `Signature`).
pub const SIGNATURE_LEN: usize = 849;
/// Header length: domain ‖ program ‖ asset ‖ nonce ‖ tag.
pub const HEADER_LEN: usize = 18 + 32 + 32 + 8 + 1;
/// Largest encoded message (a Transfer).
pub const MAX_MESSAGE_LEN: usize = HEADER_LEN + 32 + SEAL_LEN;

/// Action tag for [`Action::Transfer`].
pub const TAG_TRANSFER: u8 = 1;
/// Action tag for [`Action::List`].
pub const TAG_LIST: u8 = 2;

/// A seal public key.
pub type Seal = [u8; SEAL_LEN];

/// What the seal holder authorizes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Action {
    /// Move the asset to `new_owner` and install `next_seal`.
    /// Transfer to self (same owner) is how a seller cancels a listing,
    /// signed with the fallback seal.
    Transfer {
        new_owner: [u8; 32],
        next_seal: Seal,
    },
    /// Offer the asset for `price_lamports`. Installs `fallback_seal`
    /// (the seller's next seal) so the seller can still cancel.
    List {
        price_lamports: u64,
        fallback_seal: Seal,
    },
}

impl Action {
    /// The action's tag byte.
    pub const fn tag(&self) -> u8 {
        match self {
            Action::Transfer { .. } => TAG_TRANSFER,
            Action::List { .. } => TAG_LIST,
        }
    }

    /// The seal this action installs next.
    pub const fn next_seal(&self) -> &Seal {
        match self {
            Action::Transfer { next_seal, .. } => next_seal,
            Action::List { fallback_seal, .. } => fallback_seal,
        }
    }
}

/// One fully specified seal message.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SealMessage {
    pub program_id: [u8; 32],
    pub asset: [u8; 32],
    pub nonce: u64,
    pub action: Action,
}

impl SealMessage {
    /// Write the canonical bytes into `out` and return how many were written.
    pub fn encode(&self, out: &mut [u8; MAX_MESSAGE_LEN]) -> usize {
        let mut w = Writer { buf: out, pos: 0 };
        w.put(DOMAIN);
        w.put(&self.program_id);
        w.put(&self.asset);
        w.put(&self.nonce.to_le_bytes());
        w.put(&[self.action.tag()]);
        match &self.action {
            Action::Transfer {
                new_owner,
                next_seal,
            } => {
                w.put(new_owner);
                w.put(next_seal);
            }
            Action::List {
                price_lamports,
                fallback_seal,
            } => {
                w.put(&price_lamports.to_le_bytes());
                w.put(fallback_seal);
            }
        }
        w.pos
    }

    /// The 32-byte digest a seal signs: `sha256(encode())`.
    pub fn digest(&self) -> [u8; 32] {
        let mut buf = [0u8; MAX_MESSAGE_LEN];
        let len = self.encode(&mut buf);
        solana_sha256_hasher::hash(&buf[..len]).to_bytes()
    }

    /// Parse canonical bytes. Rejects unknown tags, a wrong domain and trailing bytes.
    pub fn decode(bytes: &[u8]) -> Option<Self> {
        let mut r = Reader { buf: bytes, pos: 0 };
        if r.take::<18>()? != *DOMAIN {
            return None;
        }
        let program_id = r.take::<32>()?;
        let asset = r.take::<32>()?;
        let nonce = u64::from_le_bytes(r.take::<8>()?);
        let action = match r.take::<1>()?[0] {
            TAG_TRANSFER => Action::Transfer {
                new_owner: r.take::<32>()?,
                next_seal: r.take::<SEAL_LEN>()?,
            },
            TAG_LIST => Action::List {
                price_lamports: u64::from_le_bytes(r.take::<8>()?),
                fallback_seal: r.take::<SEAL_LEN>()?,
            },
            _ => return None,
        };
        if r.pos != bytes.len() {
            return None;
        }
        Some(Self {
            program_id,
            asset,
            nonce,
            action,
        })
    }
}

struct Writer<'a> {
    buf: &'a mut [u8; MAX_MESSAGE_LEN],
    pos: usize,
}
impl Writer<'_> {
    fn put(&mut self, b: &[u8]) {
        self.buf[self.pos..self.pos + b.len()].copy_from_slice(b);
        self.pos += b.len();
    }
}

struct Reader<'a> {
    buf: &'a [u8],
    pos: usize,
}
impl Reader<'_> {
    fn take<const N: usize>(&mut self) -> Option<[u8; N]> {
        let s = self.buf.get(self.pos..self.pos + N)?;
        self.pos += N;
        s.try_into().ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(action: Action) -> SealMessage {
        SealMessage {
            program_id: [7; 32],
            asset: [9; 32],
            nonce: 3,
            action,
        }
    }

    #[test]
    fn transfer_layout_is_exact() {
        let m = sample(Action::Transfer {
            new_owner: [1; 32],
            next_seal: [2; SEAL_LEN],
        });
        let mut b = [0u8; MAX_MESSAGE_LEN];
        let n = m.encode(&mut b);
        assert_eq!(n, 164);
        assert_eq!(&b[..18], DOMAIN);
        assert_eq!(&b[18..50], &[7; 32]);
        assert_eq!(&b[50..82], &[9; 32]);
        assert_eq!(&b[82..90], &3u64.to_le_bytes());
        assert_eq!(b[90], TAG_TRANSFER);
        assert_eq!(&b[91..123], &[1; 32]);
        assert_eq!(&b[123..164], &[2; SEAL_LEN]);
        assert_eq!(SealMessage::decode(&b[..n]), Some(m));
    }

    #[test]
    fn list_layout_is_exact() {
        let m = sample(Action::List {
            price_lamports: 1_500_000_000,
            fallback_seal: [4; SEAL_LEN],
        });
        let mut b = [0u8; MAX_MESSAGE_LEN];
        let n = m.encode(&mut b);
        assert_eq!(n, 140);
        assert_eq!(b[90], TAG_LIST);
        assert_eq!(&b[91..99], &1_500_000_000u64.to_le_bytes());
        assert_eq!(SealMessage::decode(&b[..n]), Some(m));
    }

    #[test]
    fn every_field_changes_the_digest() {
        let base = sample(Action::Transfer {
            new_owner: [1; 32],
            next_seal: [2; SEAL_LEN],
        });
        let d = base.digest();
        let mut v = base;
        v.program_id[0] ^= 1;
        assert_ne!(v.digest(), d);
        let mut v = base;
        v.asset[31] ^= 1;
        assert_ne!(v.digest(), d);
        let mut v = base;
        v.nonce += 1;
        assert_ne!(v.digest(), d);
        let v = SealMessage {
            action: Action::Transfer {
                new_owner: [1; 32],
                next_seal: [3; SEAL_LEN],
            },
            ..base
        };
        assert_ne!(v.digest(), d);
    }

    #[test]
    fn decode_rejects_junk() {
        let m = sample(Action::List {
            price_lamports: 5,
            fallback_seal: [4; SEAL_LEN],
        });
        let mut b = [0u8; MAX_MESSAGE_LEN];
        let n = m.encode(&mut b);
        assert!(SealMessage::decode(&b[..n - 1]).is_none(), "truncated");
        let mut long = [0u8; MAX_MESSAGE_LEN + 1];
        long[..n].copy_from_slice(&b[..n]);
        assert!(
            SealMessage::decode(&long[..n + 1]).is_none(),
            "trailing byte"
        );
        let mut bad = b;
        bad[0] = b'X';
        assert!(SealMessage::decode(&bad[..n]).is_none(), "domain");
        let mut bad = b;
        bad[90] = 9;
        assert!(SealMessage::decode(&bad[..n]).is_none(), "tag");
    }
}
