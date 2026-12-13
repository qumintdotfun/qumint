//! Qumint seal keys in the browser. EXPERIMENTAL, UNAUDITED.
//! A thin WebAssembly wrapper over `wm-seal` (the same code the devnet proof used),
//! so the website derives and signs byte-for-byte like the tested Rust client.
//! The SpendGuard rule ("record before you release a signature") is kept by the
//! website in browser storage; `message_digest` gives it the value to record.

use wasm_bindgen::prelude::*;
use wm_msg::{Action, SealMessage, SEAL_LEN};
use wm_seal::Seed;

fn arr32(v: &[u8], what: &str) -> Result<[u8; 32], JsError> {
    v.try_into().map_err(|_| JsError::new(&format!("{what} must be 32 bytes")))
}
fn seal41(v: &[u8]) -> Result<[u8; SEAL_LEN], JsError> {
    v.try_into().map_err(|_| JsError::new("seal must be 41 bytes"))
}
fn seed_from_words(words: &str) -> Result<Seed, JsError> {
    let m = bip39::Mnemonic::parse_normalized(words.trim()).map_err(|e| JsError::new(&format!("bad recovery words: {e}")))?;
    let ent = m.to_entropy();
    let b: [u8; 32] = ent.as_slice().try_into().map_err(|_| JsError::new("need 24 words"))?;
    Ok(Seed::from_bytes(b))
}

/// A fresh random seed, as 24 recovery words (BIP-39 English list, 256-bit entropy).
#[wasm_bindgen]
pub fn new_seed_words() -> Result<String, JsError> {
    let mut b = [0u8; 32];
    getrandom::getrandom(&mut b).map_err(|e| JsError::new(&e.to_string()))?;
    let m = bip39::Mnemonic::from_entropy(&b).map_err(|e| JsError::new(&e.to_string()))?;
    Ok(m.to_string())
}

/// True if the 24 words are a valid seed (checksum included).
#[wasm_bindgen]
pub fn check_seed_words(words: &str) -> bool {
    seed_from_words(words).is_ok()
}

/// Public seal key (41 bytes) that guards `asset` at `nonce`.
#[wasm_bindgen]
pub fn seal_key(words: &str, asset: &[u8], nonce: u64) -> Result<Vec<u8>, JsError> {
    Ok(seed_from_words(words)?.seal_key(&arr32(asset, "asset")?, nonce).to_vec())
}

fn build(program_id: &[u8], asset: &[u8], nonce: u64, tag: u8, a: &[u8], price: u64, next_seal: &[u8]) -> Result<SealMessage, JsError> {
    let action = match tag {
        1 => Action::Transfer { new_owner: arr32(a, "new owner")?, next_seal: seal41(next_seal)? },
        2 => Action::List { price_lamports: price, fallback_seal: seal41(next_seal)? },
        _ => return Err(JsError::new("unknown action")),
    };
    Ok(SealMessage { program_id: arr32(program_id, "program id")?, asset: arr32(asset, "asset")?, nonce, action })
}

/// sha256 digest of the canonical message. The site records (asset, nonce) -> digest
/// BEFORE asking for a signature, and refuses to sign a different digest for the same seal.
/// tag 1 = Transfer (a = new owner, price ignored), tag 2 = List (a ignored).
#[wasm_bindgen]
pub fn message_digest(program_id: &[u8], asset: &[u8], nonce: u64, tag: u8, a: &[u8], price: u64, next_seal: &[u8]) -> Result<Vec<u8>, JsError> {
    Ok(build(program_id, asset, nonce, tag, a, price, next_seal)?.digest().to_vec())
}

/// The 849-byte seal signature. Deterministic: same words + same message = same bytes.
#[wasm_bindgen]
pub fn sign(words: &str, program_id: &[u8], asset: &[u8], nonce: u64, tag: u8, a: &[u8], price: u64, next_seal: &[u8]) -> Result<Vec<u8>, JsError> {
    let msg = build(program_id, asset, nonce, tag, a, price, next_seal)?;
    let seed = seed_from_words(words)?;
    let sig = seed.sign_unguarded(&msg).map_err(|_| JsError::new("signing failed"))?;
    if !wm_seal::verify(&seed.seal_key(&msg.asset, nonce), &msg, &sig) {
        return Err(JsError::new("self-check failed"));
    }
    Ok(sig.to_vec())
}

// ---------- Seal Vault (QUMINT) ----------
// Vault tag 1 = Withdraw (amount, recipient, next seal), tag 2 = SetLock (lock_until in `amount` as i64, next seal).
// The vault address plays the role of the asset: its seal at nonce n is seal_key(words, vault, n).

fn build_vault(program_id: &[u8], vault: &[u8], nonce: u64, tag: u8, amount: i64, recipient: &[u8], next_seal: &[u8]) -> Result<wm_msg::VaultMessage, JsError> {
    use wm_msg::VaultAction;
    let action = match tag {
        1 if amount >= 0 => VaultAction::Withdraw { amount: amount as u64, recipient: arr32(recipient, "recipient")?, next_seal: seal41(next_seal)? },
        2 => VaultAction::SetLock { lock_until: amount, next_seal: seal41(next_seal)? },
        _ => return Err(JsError::new("unknown vault action")),
    };
    Ok(wm_msg::VaultMessage { program_id: arr32(program_id, "program id")?, vault: arr32(vault, "vault")?, nonce, action })
}

/// Digest of a vault message, for the site's spend record (record it BEFORE signing).
#[wasm_bindgen]
pub fn vault_message_digest(program_id: &[u8], vault: &[u8], nonce: u64, tag: u8, amount: i64, recipient: &[u8], next_seal: &[u8]) -> Result<Vec<u8>, JsError> {
    Ok(build_vault(program_id, vault, nonce, tag, amount, recipient, next_seal)?.digest().to_vec())
}

/// The 849-byte vault seal signature. Deterministic.
#[wasm_bindgen]
pub fn sign_vault(words: &str, program_id: &[u8], vault: &[u8], nonce: u64, tag: u8, amount: i64, recipient: &[u8], next_seal: &[u8]) -> Result<Vec<u8>, JsError> {
    let msg = build_vault(program_id, vault, nonce, tag, amount, recipient, next_seal)?;
    let seed = seed_from_words(words)?;
    let sig = seed.sign_vault_unguarded(&msg).map_err(|_| JsError::new("signing failed"))?;
    if !wm_seal::verify_vault(&seed.seal_key(&msg.vault, nonce), &msg, &sig) {
        return Err(JsError::new("self-check failed"));
    }
    Ok(sig.to_vec())
}

/// Vault id k for this seed: sha256("QUMINT/VAULT-ID" || seal_key(words, "QUMINT/VAULT-ID" padded, k)).
/// Derived from the words, so a restored seed finds its vaults again (k = 0, 1, 2...).
#[wasm_bindgen]
pub fn vault_id(words: &str, k: u64) -> Result<Vec<u8>, JsError> {
    let mut tag = [0u8; 32];
    tag[..15].copy_from_slice(b"QUMINT/VAULT-ID");
    let pk = seed_from_words(words)?.seal_key(&tag, k);
    let mut buf = Vec::with_capacity(15 + pk.len());
    buf.extend_from_slice(b"QUMINT/VAULT-ID");
    buf.extend_from_slice(&pk);
    Ok(wm_msg::sha256(&buf).to_vec())
}
