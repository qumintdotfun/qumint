//! # wm-seal: Wintermint seal keys
//!
//! **Key rule.** One 32-byte backup seed derives every seal key. The key that
//! guards an asset at nonce `n` is `seal_key(seed, asset, n)`.
//!
//! **Spend rule.** A seal key signs exactly ONE message, ever. Signing here is
//! deterministic (the Winternitz salt is derived from the seed and the message
//! digest), so retrying the *same* message gives the *same* signature and is
//! safe. Signing a *different* message with the same key would let anyone
//! forge signatures, so [`SpendGuard`] records "seal X signed message Y" on
//! disk, and flushes it, *before* it releases a signature.
//!
//! Scheme: solana-winternitz 0.3.0 (DKKW25 target-sum Winternitz, Keccak-256).
//! 41-byte public keys, 849-byte signatures. Unaudited.

use std::collections::HashMap;
use std::fs::{File, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};

use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use sha2::Sha256;
use solana_winternitz::hazmat::SecretKey;
use solana_winternitz::{SigningError, PUBLIC_KEY_LEN, SIGNATURE_LEN};
use wm_msg::{SealMessage, VaultMessage};

pub use wm_msg;

const _: () = assert!(PUBLIC_KEY_LEN == wm_msg::SEAL_LEN);
const _: () = assert!(SIGNATURE_LEN == wm_msg::SIGNATURE_LEN);

/// HKDF salt: separates Wintermint keys from anything else derived from the same bytes.
const KDF_SALT: &[u8] = b"WINTERMINT/SEED/v1";
/// One seal's secret material: 36 chains x 23 bytes, plus the 18-byte public parameter.
const SEAL_MATERIAL_LEN: usize = 828 + 18;

/// The 32-byte backup seed. Lose it and you lose every sealed NFT it guards.
pub struct Seed([u8; 32]);

impl Drop for Seed {
    fn drop(&mut self) {
        for b in self.0.iter_mut() {
            // SAFETY: valid, aligned, exclusively borrowed byte.
            unsafe { core::ptr::write_volatile(b, 0) };
        }
    }
}

impl Seed {
    /// Wrap existing seed bytes (for example, restored from a backup).
    pub fn from_bytes(bytes: [u8; 32]) -> Self {
        Self(bytes)
    }

    /// A fresh random seed from the operating system's secure random source.
    pub fn generate() -> Result<Self, getrandom::Error> {
        let mut b = [0u8; 32];
        getrandom::getrandom(&mut b)?;
        Ok(Self(b))
    }

    /// Parse 64 hex characters.
    pub fn from_hex(s: &str) -> Option<Self> {
        let s = s.trim();
        if s.len() != 64 {
            return None;
        }
        let mut b = [0u8; 32];
        for (i, out) in b.iter_mut().enumerate() {
            *out = u8::from_str_radix(&s[2 * i..2 * i + 2], 16).ok()?;
        }
        Some(Self(b))
    }

    /// The seed as 64 hex characters, for backup.
    pub fn to_hex(&self) -> String {
        hex(&self.0)
    }

    fn hkdf(&self) -> Hkdf<Sha256> {
        Hkdf::<Sha256>::new(Some(KDF_SALT), &self.0)
    }

    fn secret(&self, asset: &[u8; 32], nonce: u64) -> SecretKey {
        let mut material = [0u8; SEAL_MATERIAL_LEN];
        self.hkdf()
            .expand_multi_info(&[b"seal", asset, &nonce.to_le_bytes()], &mut material)
            .expect("846 bytes is within HKDF-SHA256's limit");
        let mut pos = 0;
        let key = SecretKey::generate(|buf: &mut [u8]| {
            let end = pos + buf.len();
            buf.copy_from_slice(material.get(pos..end).ok_or(SigningError::Corrupt)?);
            pos = end;
            Ok(())
        })
        .expect("derived material has exactly the required length");
        wipe(&mut material);
        key
    }

    /// `seal_key(asset, n)`: the 41-byte public seal that guards `asset` at nonce `n`.
    pub fn seal_key(&self, asset: &[u8; 32], nonce: u64) -> [u8; PUBLIC_KEY_LEN] {
        self.secret(asset, nonce).verifying_key().to_bytes()
    }

    /// Sign WITHOUT recording the spend. Only [`SpendGuard`] and tests should call this.
    /// Deterministic: the same seed and message always give the same signature.
    pub fn sign_unguarded(&self, msg: &SealMessage) -> Result<[u8; SIGNATURE_LEN], SigningError> {
        self.sign_digest_unguarded(&msg.asset, msg.nonce, &msg.digest())
    }

    /// Same as [`Seed::sign_unguarded`], for a Seal Vault message (the vault address is the "asset").
    pub fn sign_vault_unguarded(&self, msg: &VaultMessage) -> Result<[u8; SIGNATURE_LEN], SigningError> {
        self.sign_digest_unguarded(&msg.vault, msg.nonce, &msg.digest())
    }

    fn sign_digest_unguarded(&self, asset: &[u8; 32], nonce: u64, digest: &[u8; 32]) -> Result<[u8; SIGNATURE_LEN], SigningError> {
        let key = self.secret(asset, nonce);
        let mut salt_key = [0u8; 32];
        self.hkdf()
            .expand_multi_info(
                &[b"salt", asset, &nonce.to_le_bytes()],
                &mut salt_key,
            )
            .expect("32 bytes is within HKDF-SHA256's limit");
        let mut counter: u32 = 0;
        let sig = key.sign_at(0, digest, |buf: &mut [u8]| {
            // Salt candidate i = HMAC(salt_key, digest || i), truncated to the salt length.
            let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(&salt_key)
                .map_err(|_| SigningError::Corrupt)?;
            mac.update(digest);
            mac.update(&counter.to_le_bytes());
            let out = mac.finalize().into_bytes();
            buf.copy_from_slice(out.get(..buf.len()).ok_or(SigningError::Corrupt)?);
            counter += 1;
            Ok(())
        });
        wipe(&mut salt_key);
        Ok(sig?.to_bytes())
    }
}

/// Verify a seal signature over a message (host-side check; the program does the same on-chain).
pub fn verify(seal: &[u8; PUBLIC_KEY_LEN], msg: &SealMessage, sig: &[u8; SIGNATURE_LEN]) -> bool {
    let vk = solana_winternitz::VerifyingKey::from_bytes(seal);
    let s = solana_winternitz::Signature::from_bytes(sig);
    vk.verify(&msg.digest(), &s).is_ok()
}

/// Verify a vault seal signature.
pub fn verify_vault(seal: &[u8; PUBLIC_KEY_LEN], msg: &VaultMessage, sig: &[u8; SIGNATURE_LEN]) -> bool {
    let vk = solana_winternitz::VerifyingKey::from_bytes(seal);
    let s = solana_winternitz::Signature::from_bytes(sig);
    vk.verify(&msg.digest(), &s).is_ok()
}

/// Why [`SpendGuard`] refused to sign.
#[derive(Debug)]
pub enum GuardError {
    /// This seal already signed a different message. Signing again would expose it to forgery.
    AlreadySpent { asset: [u8; 32], nonce: u64 },
    /// The spend record could not be read or written.
    Io(std::io::Error),
    /// The spend record file is damaged.
    Corrupt(String),
    /// The Winternitz signer failed.
    Sign(SigningError),
}

impl std::fmt::Display for GuardError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            GuardError::AlreadySpent { asset, nonce } => write!(
                f,
                "seal {} for asset {} already signed a different message; refusing to sign again",
                nonce,
                hex(asset)
            ),
            GuardError::Io(e) => write!(f, "spend record I/O error: {e}"),
            GuardError::Corrupt(l) => write!(f, "spend record is damaged near: {l}"),
            GuardError::Sign(e) => write!(f, "signing failed: {e}"),
        }
    }
}
impl std::error::Error for GuardError {}
impl From<std::io::Error> for GuardError {
    fn from(e: std::io::Error) -> Self {
        GuardError::Io(e)
    }
}

/// The durable record of which seal signed which message.
///
/// File format: one line per spend, `asset_hex nonce digest_hex`. Append-only;
/// each line is flushed to disk before the signature is returned.
/// Keep this file next to your seed backup and never restore an older copy.
pub struct SpendGuard {
    path: PathBuf,
    spent: HashMap<([u8; 32], u64), [u8; 32]>,
}

impl SpendGuard {
    /// Open (or create) the spend record at `path`.
    pub fn open(path: impl AsRef<Path>) -> Result<Self, GuardError> {
        let path = path.as_ref().to_path_buf();
        let mut spent = HashMap::new();
        if path.exists() {
            for line in BufReader::new(File::open(&path)?).lines() {
                let line = line?;
                if line.trim().is_empty() {
                    continue;
                }
                let mut it = line.split_whitespace();
                let parsed = (|| {
                    let asset = unhex32(it.next()?)?;
                    let nonce = it.next()?.parse::<u64>().ok()?;
                    let digest = unhex32(it.next()?)?;
                    Some((asset, nonce, digest))
                })();
                let (asset, nonce, digest) =
                    parsed.ok_or_else(|| GuardError::Corrupt(line.clone()))?;
                if let Some(prev) = spent.insert((asset, nonce), digest) {
                    if prev != digest {
                        return Err(GuardError::Corrupt(line));
                    }
                }
            }
        }
        Ok(Self { path, spent })
    }

    /// Has this seal already been used? Returns the digest it signed.
    pub fn spent_digest(&self, asset: &[u8; 32], nonce: u64) -> Option<[u8; 32]> {
        self.spent.get(&(*asset, nonce)).copied()
    }

    /// Sign `msg` with `seal_key(asset, nonce)`, recording the spend first.
    /// Re-signing the exact same message returns the same signature.
    pub fn sign(&mut self, seed: &Seed, msg: &SealMessage) -> Result<[u8; SIGNATURE_LEN], GuardError> {
        self.record(&msg.asset, msg.nonce, &msg.digest())?;
        seed.sign_unguarded(msg).map_err(GuardError::Sign)
    }

    /// Sign a Seal Vault message with `seal_key(vault, nonce)`, recording the spend first.
    pub fn sign_vault(&mut self, seed: &Seed, msg: &VaultMessage) -> Result<[u8; SIGNATURE_LEN], GuardError> {
        self.record(&msg.vault, msg.nonce, &msg.digest())?;
        seed.sign_vault_unguarded(msg).map_err(GuardError::Sign)
    }

    fn record(&mut self, asset: &[u8; 32], nonce: u64, digest: &[u8; 32]) -> Result<(), GuardError> {
        match self.spent_digest(asset, nonce) {
            Some(prev) if prev != *digest => Err(GuardError::AlreadySpent { asset: *asset, nonce }),
            Some(_) => Ok(()), // exact retry: deterministic, safe
            None => {
                let mut f = OpenOptions::new().create(true).append(true).open(&self.path)?;
                writeln!(f, "{} {} {}", hex(asset), nonce, hex(digest))?;
                f.sync_all()?;
                self.spent.insert((*asset, nonce), *digest);
                Ok(())
            }
        }
    }
}

fn wipe(b: &mut [u8]) {
    for x in b.iter_mut() {
        // SAFETY: valid, aligned, exclusively borrowed byte.
        unsafe { core::ptr::write_volatile(x, 0) };
    }
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn unhex32(s: &str) -> Option<[u8; 32]> {
    if s.len() != 64 {
        return None;
    }
    let mut b = [0u8; 32];
    for (i, out) in b.iter_mut().enumerate() {
        *out = u8::from_str_radix(&s[2 * i..2 * i + 2], 16).ok()?;
    }
    Some(b)
}

#[cfg(test)]
mod tests {
    use super::*;
    use wm_msg::{Action, SealMessage};

    const PROGRAM: [u8; 32] = [0xAA; 32];
    const ASSET: [u8; 32] = [0x11; 32];

    fn seed() -> Seed {
        Seed::from_bytes([42; 32])
    }

    fn transfer(seed: &Seed, nonce: u64, to: u8) -> SealMessage {
        SealMessage {
            program_id: PROGRAM,
            asset: ASSET,
            nonce,
            action: Action::Transfer {
                new_owner: [to; 32],
                next_seal: seed.seal_key(&ASSET, nonce + 1),
            },
        }
    }

    #[test]
    fn keys_are_deterministic_and_distinct() {
        let s = seed();
        assert_eq!(s.seal_key(&ASSET, 0), seed().seal_key(&ASSET, 0));
        assert_ne!(
            s.seal_key(&ASSET, 0),
            s.seal_key(&ASSET, 1),
            "next nonce, new key"
        );
        assert_ne!(
            s.seal_key(&ASSET, 0),
            s.seal_key(&[0x12; 32], 0),
            "other asset, new key"
        );
        assert_ne!(
            s.seal_key(&ASSET, 0),
            Seed::from_bytes([43; 32]).seal_key(&ASSET, 0),
            "other seed"
        );
    }

    #[test]
    fn signature_verifies_and_is_deterministic() {
        let s = seed();
        let m = transfer(&s, 0, 5);
        let a = s.sign_unguarded(&m).unwrap();
        let b = s.sign_unguarded(&m).unwrap();
        assert_eq!(a, b, "retries give the same signature");
        assert!(verify(&s.seal_key(&ASSET, 0), &m, &a));
    }

    #[test]
    fn signature_does_not_verify_for_other_message_or_key() {
        let s = seed();
        let m = transfer(&s, 0, 5);
        let sig = s.sign_unguarded(&m).unwrap();
        assert!(
            !verify(&s.seal_key(&ASSET, 0), &transfer(&s, 0, 6), &sig),
            "other recipient"
        );
        assert!(!verify(&s.seal_key(&ASSET, 1), &m, &sig), "other seal");
        let mut bad = sig;
        bad[100] ^= 1;
        assert!(
            !verify(&s.seal_key(&ASSET, 0), &m, &bad),
            "tampered signature"
        );
    }

    #[test]
    fn spend_guard_allows_retry_refuses_second_message_and_survives_restart() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("spent.log");
        let s = seed();
        let m1 = transfer(&s, 0, 5);
        let m2 = transfer(&s, 0, 6);

        let mut g = SpendGuard::open(&path).unwrap();
        let sig1 = g.sign(&s, &m1).unwrap();
        assert_eq!(g.sign(&s, &m1).unwrap(), sig1, "exact retry is fine");
        assert!(matches!(
            g.sign(&s, &m2),
            Err(GuardError::AlreadySpent { nonce: 0, .. })
        ));

        // Reopen from disk: the record must survive.
        let mut g2 = SpendGuard::open(&path).unwrap();
        assert!(matches!(
            g2.sign(&s, &m2),
            Err(GuardError::AlreadySpent { .. })
        ));
        assert_eq!(g2.sign(&s, &m1).unwrap(), sig1);
        // The next nonce is a fresh key.
        assert!(g2.sign(&s, &transfer(&s, 1, 6)).is_ok());
    }

    #[test]
    fn seed_hex_round_trip() {
        let s = Seed::generate().unwrap();
        let h = s.to_hex();
        assert_eq!(Seed::from_hex(&h).unwrap().to_hex(), h);
        assert!(Seed::from_hex("zz").is_none());
    }

    #[test]
    fn vault_signatures_verify_and_are_guarded() {
        use wm_msg::VaultAction;
        let sd = seed();
        let vault = [42u8; 32];
        let m = VaultMessage { program_id: [7; 32], vault, nonce: 0,
            action: VaultAction::Withdraw { amount: 5, recipient: [1; 32], next_seal: sd.seal_key(&vault, 1) } };
        let sig = sd.sign_vault_unguarded(&m).unwrap();
        assert!(verify_vault(&sd.seal_key(&vault, 0), &m, &sig));
        assert!(!verify_vault(&sd.seal_key(&vault, 1), &m, &sig));
        let dir = std::env::temp_dir().join(format!("wmv-{}", std::process::id()));
        let _ = std::fs::remove_file(&dir);
        let mut g = SpendGuard::open(&dir).unwrap();
        assert_eq!(g.sign_vault(&sd, &m).unwrap(), sig);
        assert_eq!(g.sign_vault(&sd, &m).unwrap(), sig, "exact retry is fine");
        let other = VaultMessage { action: VaultAction::Withdraw { amount: 6, recipient: [1; 32], next_seal: sd.seal_key(&vault, 1) }, ..m };
        assert!(matches!(g.sign_vault(&sd, &other), Err(GuardError::AlreadySpent { .. })));
        let _ = std::fs::remove_file(&dir);
    }
}
