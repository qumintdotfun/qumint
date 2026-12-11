//! Pure rules with no accounts involved, so they can be unit-tested on any computer.

use wm_msg::{Action, SealMessage, SEAL_LEN, SIGNATURE_LEN};

/// Basis points: 10_000 = 100%.
pub const BPS: u64 = 10_000;
/// The platform fee can never be set above 10%.
pub const MAX_FEE_BPS: u16 = 1_000;
/// A collection's creator royalty (paid on every resale) can never be set above 25%.
pub const MAX_ROYALTY_BPS: u16 = 2_500;
/// The platform's own fee on each resale can never be set above 10% of the price.
pub const MAX_SALE_FEE_BPS: u16 = 1_000;
/// The platform minimum for a collection royalty can never be set above 10%.
pub const MAX_MIN_TRADE_FEE_BPS: u16 = 1_000;
/// Fixed-point scale for holder rewards per NFT.
pub const REWARD_SCALE: u128 = 1_000_000_000_000;

/// Longest allowlist proof accepted: 13 steps = up to 8,192 wallets. An allowlist mint is about
/// 751 bytes plus 32 per step and a transaction holds 1,232, so 13 steps (1,167 bytes) still
/// leaves room for a priority fee; 16 steps would not fit at all.
pub const MAX_PROOF_LEN: usize = 13;

/// Allowlist leaf: sha256(0x00 || wallet || allowance u16 LE).
pub fn allowlist_leaf(wallet: &[u8; 32], allowance: u16) -> [u8; 32] {
    solana_sha256_hasher::hashv(&[&[0u8], wallet, &allowance.to_le_bytes()]).to_bytes()
}

/// Inner node: sha256(0x01 || smaller || larger), so proofs need no left/right flags.
pub fn merkle_parent(a: &[u8; 32], b: &[u8; 32]) -> [u8; 32] {
    let (lo, hi) = if a <= b { (a, b) } else { (b, a) };
    solana_sha256_hasher::hashv(&[&[1u8], lo, hi]).to_bytes()
}

pub fn merkle_verify(root: &[u8; 32], leaf: &[u8; 32], proof: &[[u8; 32]]) -> bool {
    let mut h = *leaf;
    for p in proof {
        h = merkle_parent(&h, p);
    }
    &h == root
}

/// Metaplex Core `Key::AssetV1`: the first byte of a Core asset account.
pub const CORE_ASSET_V1: u8 = 1;

/// Read the owner of a Metaplex Core asset: byte 0 is the account kind
/// (`AssetV1` = 1) and bytes 1..33 are the owner.
pub fn core_asset_owner(data: &[u8]) -> Option<[u8; 32]> {
    if *data.first()? != CORE_ASSET_V1 {
        return None;
    }
    data.get(1..33)?.try_into().ok()
}

/// How a resale price is split: `sale_fee_bps` of the price to the platform,
/// `royalty_bps` of the price to the creator, who passes `holder_share_bps` of the
/// royalty on to holders, and the rest to the seller. Every lamport goes somewhere.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub struct TradeSplit {
    pub platform: u64,
    pub creator: u64,
    pub holders: u64,
    pub seller: u64,
}

pub fn split_trade(price: u64, royalty_bps: u16, sale_fee_bps: u16, holder_share_bps: u16) -> Option<TradeSplit> {
    if royalty_bps as u64 + sale_fee_bps as u64 > BPS || holder_share_bps as u64 > BPS {
        return None;
    }
    // Platform fee and creator royalty are separate cuts of the price; the platform
    // takes nothing from the royalty.
    let platform = (price as u128 * sale_fee_bps as u128 / BPS as u128) as u64;
    let royalty = (price as u128 * royalty_bps as u128 / BPS as u128) as u64;
    let holders = (royalty as u128 * holder_share_bps as u128 / BPS as u128) as u64;
    Some(TradeSplit { platform, creator: royalty - holders, holders, seller: price - platform - royalty })
}

/// Add `amount` lamports of holder rewards shared by `holders` NFTs.
pub fn reward_index_add(index: u128, amount: u64, holders: u32) -> u128 {
    if holders == 0 || amount == 0 {
        return index;
    }
    index + amount as u128 * REWARD_SCALE / holders as u128
}

/// Lamports an NFT can claim: what accrued since it last collected.
pub fn pending_reward(index: u128, debt: u128) -> u64 {
    (index.saturating_sub(debt) / REWARD_SCALE) as u64
}

/// A primary mint: the platform fee comes out, the creator gets the rest.
pub fn split_mint(price: u64, fee_bps: u16) -> Option<(u64, u64)> {
    let platform = (price as u128 * fee_bps as u128 / BPS as u128) as u64;
    Some((platform, price.checked_sub(platform)?))
}

/// Split the platform fee: `treasury_share_bps` to the dev wallet, the rest to the
/// buyback-and-burn buyback. Rounding favours the buyback.
pub fn split_fee(fee: u64, treasury_share_bps: u16) -> Option<(u64, u64)> {
    if treasury_share_bps as u64 > BPS {
        return None;
    }
    let dev = (fee as u128 * treasury_share_bps as u128 / BPS as u128) as u64;
    Some((fee.checked_sub(dev)?, dev))
}

/// SlotHashes sysvar layout: u64 count, then `count` entries of (u64 slot, [u8; 32] hash),
/// newest first. Returns the hash of the oldest block whose slot is >= `target`,
/// but only if the list still reaches back to `target` (so the answer can't
/// change by waiting). Otherwise None, and the caller uses a fixed fallback.
pub fn block_hash_at_or_after(data: &[u8], target: u64) -> Option<[u8; 32]> {
    let count = u64::from_le_bytes(data.get(..8)?.try_into().ok()?) as usize;
    let mut best: Option<[u8; 32]> = None;
    let mut oldest_seen = u64::MAX;
    for i in 0..count {
        let at = 8 + i * 40;
        let Some(e) = data.get(at..at + 40) else { break };
        let slot = u64::from_le_bytes(e[..8].try_into().ok()?);
        oldest_seen = oldest_seen.min(slot);
        if slot >= target {
            best = Some(e[8..40].try_into().ok()?);
        } else {
            break; // newest first: everything after this is older still
        }
    }
    // The list must contain a block older than target (or exactly target),
    // otherwise the true "first block at/after target" may have dropped off.
    if oldest_seen <= target { best } else { None }
}

/// Slot of the newest block recorded in SlotHashes (entries are newest first), if any.
pub fn newest_slot(data: &[u8]) -> Option<u64> {
    let count = u64::from_le_bytes(data.get(..8)?.try_into().ok()?);
    if count == 0 { return None; }
    Some(u64::from_le_bytes(data.get(8..16)?.try_into().ok()?))
}

/// The reveal shuffle: sha256(provenance || target_slot || block hash or "late").
pub fn reveal_offset(provenance: &[u8; 32], target_slot: u64, hash: Option<&[u8; 32]>, files: u32) -> u32 {
    let tag: &[u8] = match hash {
        Some(h) => h,
        None => b"late",
    };
    let h = solana_sha256_hasher::hashv(&[provenance, &target_slot.to_le_bytes(), tag]);
    let mut first = [0u8; 4];
    first.copy_from_slice(&h.to_bytes()[..4]);
    u32::from_le_bytes(first) % files.max(1)
}

/// Verify that `seal` signed exactly this message.
pub fn seal_signed(seal: &[u8; SEAL_LEN], msg: &SealMessage, signature: &[u8]) -> bool {
    if signature.len() != SIGNATURE_LEN {
        return false;
    }
    let Ok(sig) = solana_winternitz::Signature::ref_from_bytes(signature) else {
        return false;
    };
    let vk = solana_winternitz::VerifyingKey::from_bytes(seal);
    vk.verify(&msg.digest(), sig).is_ok()
}

/// An action is well formed: a listing needs a non-zero price, and the next
/// seal must differ from the current one (a seal is never reinstalled).
pub fn action_is_sane(current: &[u8; SEAL_LEN], action: &Action) -> bool {
    if action.next_seal() == current {
        return false;
    }
    match action {
        Action::List { price_lamports, .. } => *price_lamports > 0,
        Action::Transfer { .. } => true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use wm_seal::Seed;

    /// Same tree the site builds: leaves sorted, odd one carried up.
    fn tree(leaves: &[[u8; 32]]) -> Vec<Vec<[u8; 32]>> {
        let mut l = leaves.to_vec();
        l.sort();
        let mut levels = vec![l];
        while levels.last().unwrap().len() > 1 {
            let cur = levels.last().unwrap();
            let next = cur.chunks(2).map(|c| if c.len() == 2 { merkle_parent(&c[0], &c[1]) } else { c[0] }).collect();
            levels.push(next);
        }
        levels
    }
    fn proof(levels: &[Vec<[u8; 32]>], leaf: &[u8; 32]) -> Vec<[u8; 32]> {
        let mut i = levels[0].iter().position(|x| x == leaf).unwrap();
        let mut out = vec![];
        for lv in &levels[..levels.len() - 1] {
            let sib = i ^ 1;
            if sib < lv.len() { out.push(lv[sib]); }
            i /= 2;
        }
        out
    }

    #[test]
    fn allowlist_proofs() {
        for n in [1usize, 2, 3, 7, 100, 1000] {
            let leaves: Vec<[u8; 32]> = (0..n).map(|i| allowlist_leaf(&[(i % 251) as u8; 32], 1 + (i / 251) as u16)).collect();
            let lv = tree(&leaves);
            let root = lv.last().unwrap()[0];
            for (i, leaf) in leaves.iter().enumerate().step_by(7) {
                let pf = proof(&lv, leaf);
                assert!(pf.len() <= MAX_PROOF_LEN);
                assert!(merkle_verify(&root, leaf, &pf), "n={n} i={i}");
                // another wallet or a bigger allowance with the same proof fails
                assert!(!merkle_verify(&root, &allowlist_leaf(&[200; 32], 9), &pf));
                let w = [(i % 251) as u8; 32];
                let a = 1 + (i / 251) as u16;
                assert!(!merkle_verify(&root, &allowlist_leaf(&w, a + 1), &pf));
            }
        }
        // an inner node can't pose as a leaf (different prefix byte)
        let leaves: Vec<[u8; 32]> = (0..4u8).map(|i| allowlist_leaf(&[i; 32], 1)).collect();
        let lv = tree(&leaves);
        assert!(!merkle_verify(&lv[2][0], &lv[1][0], &[]) || lv[1][0] == lv[2][0]);
        // known vector, shared with the site's JS
        let l = allowlist_leaf(&[7; 32], 3);
        let hex: String = l.iter().map(|b| format!("{b:02x}")).collect();
        println!("leaf([7;32],3) = {hex}");
    }

    #[test]
    fn owner_is_read_from_bytes_1_to_33() {
        let mut data = vec![0u8; 100];
        data[0] = CORE_ASSET_V1;
        data[1..33].copy_from_slice(&[7; 32]);
        assert_eq!(core_asset_owner(&data), Some([7; 32]));
        data[0] = 5; // CollectionV1
        assert_eq!(core_asset_owner(&data), None);
        assert_eq!(core_asset_owner(&[1, 2, 3]), None);
    }

    #[test]
    fn trade_split_adds_up() {
        // 1 SOL resale, 5% royalty, 1.5% platform fee, creator gives 40% of the royalty to holders
        let s = split_trade(1_000_000_000, 500, 150, 4_000).unwrap();
        assert_eq!(s.platform, 15_000_000);
        assert_eq!(s.holders, 20_000_000);
        assert_eq!(s.creator, 30_000_000);
        assert_eq!(s.seller, 935_000_000);
        // No royalty: only the platform fee comes out.
        let s = split_trade(1_000_000_000, 0, 150, 10_000).unwrap();
        assert_eq!((s.platform, s.creator, s.holders, s.seller), (15_000_000, 0, 0, 985_000_000));
        for (p, f, ps, hs) in [(u64::MAX, 2_500u16, 1_000u16, 10_000u16), (999, 1, 150, 0), (1_000_000_001, 2_500, 150, 3_333)] {
            let s = split_trade(p, f, ps, hs).unwrap();
            assert_eq!(s.platform as u128 + s.creator as u128 + s.holders as u128 + s.seller as u128, p as u128);
        }
        assert_eq!(split_trade(1, 10_001, 0, 0), None);
        assert_eq!(split_trade(1, 9_000, 1_001, 0), None);
        let (p, c) = split_mint(999, 100).unwrap();
        assert_eq!((p, c), (9, 990));
    }

    #[test]
    fn holder_rewards_never_pay_out_more_than_came_in() {
        // 7 NFTs, three deposits; some NFTs claim in between.
        let mut idx = 0u128;
        let mut debts = [0u128; 7];
        let mut paid = 0u64;
        for (k, amount) in [1_000_003u64, 17, 999_999_999].iter().enumerate() {
            idx = reward_index_add(idx, *amount, 7);
            if k == 1 { for d in debts.iter_mut().take(3) { paid += pending_reward(idx, *d); *d = idx; } }
        }
        for d in debts.iter_mut() { paid += pending_reward(idx, *d); *d = idx; }
        let total = 1_000_003u64 + 17 + 999_999_999;
        assert!(paid <= total);
        assert!(total - paid < 7 * 3, "dust only: {}", total - paid);
        assert_eq!(pending_reward(idx, idx), 0, "a new NFT starts at the current index");
        assert_eq!(reward_index_add(5, 100, 0), 5);
    }

    #[test]
    fn program_accepts_only_the_real_seal_signature() {
        let seed = Seed::from_bytes([1; 32]);
        let asset = [2; 32];
        let msg = SealMessage {
            program_id: crate::ID.to_bytes(),
            asset,
            nonce: 0,
            action: Action::Transfer {
                new_owner: [3; 32],
                next_seal: seed.seal_key(&asset, 1),
            },
        };
        let sig = seed.sign_unguarded(&msg).unwrap();
        let seal = seed.seal_key(&asset, 0);
        assert!(seal_signed(&seal, &msg, &sig));
        assert!(!seal_signed(&seal, &msg, &sig[..848]), "short signature");
        assert!(
            !seal_signed(&seed.seal_key(&asset, 1), &msg, &sig),
            "wrong seal"
        );
        let other = SealMessage { nonce: 1, ..msg };
        assert!(!seal_signed(&seal, &other, &sig), "replay at another nonce");
        let other_program = SealMessage {
            program_id: [9; 32],
            ..msg
        };
        assert!(
            !seal_signed(&seal, &other_program, &sig),
            "replay on another program"
        );
    }

    #[test]
    fn sanity_rules() {
        let cur = [1u8; SEAL_LEN];
        assert!(!action_is_sane(
            &cur,
            &Action::Transfer {
                new_owner: [0; 32],
                next_seal: cur
            }
        ));
        assert!(!action_is_sane(
            &cur,
            &Action::List {
                price_lamports: 0,
                fallback_seal: [2; SEAL_LEN]
            }
        ));
        assert!(action_is_sane(
            &cur,
            &Action::List {
                price_lamports: 1,
                fallback_seal: [2; SEAL_LEN]
            }
        ));
    }
}

#[cfg(test)]
mod size_tests {
    use super::*;
    use crate::SealAction;
    use anchor_lang::{prelude::Pubkey, InstructionData};

    /// Solana's hard limit for one transaction.
    const TX_LIMIT: usize = 1232;

    /// stage_intent must fit in one legacy transaction with one signer and
    /// five account keys (payer, seal, intent, system program, this program).
    #[test]
    fn stage_intent_fits_in_one_transaction() {
        let worst = SealAction::Transfer {
            new_owner: Pubkey::new_from_array([1; 32]),
            next_seal: [2; 41],
        };
        let data = crate::instruction::StageIntent {
            nonce: u64::MAX,
            action: worst,
            signature: vec![0; 849],
        }
        .data();
        let keys = 5;
        let tx = 1 + 64        // signature count + one signature
            + 3                // message header
            + 1 + keys * 32    // account keys
            + 32               // recent blockhash
            + 1                // instruction count
            + 1 + 1 + 4        // program index, account index count, 4 account indexes
            + 2 + data.len(); // data length (compact-u16) + data
        assert_eq!(data.len(), 943);
        println!("stage_intent transaction: {tx} of {TX_LIMIT} bytes");
        assert!(tx <= TX_LIMIT, "{tx} > {TX_LIMIT}");
    }

    fn slot_hashes(entries: &[(u64, u8)]) -> Vec<u8> {
        let mut d = (entries.len() as u64).to_le_bytes().to_vec();
        for (slot, b) in entries {
            d.extend_from_slice(&slot.to_le_bytes());
            d.extend_from_slice(&[*b; 32]);
        }
        d
    }

    #[test]
    fn fee_split_adds_up() {
        assert_eq!(split_fee(1_000, 5_000), Some((500, 500)));
        assert_eq!(split_fee(1_001, 5_000), Some((501, 500)));
        assert_eq!(split_fee(1_000, 0), Some((1_000, 0)));
        assert_eq!(split_fee(1_000, 10_000), Some((0, 1_000)));
        assert_eq!(split_fee(1_000, 10_001), None);
        let (a, b) = split_fee(u64::MAX, 3_333).unwrap();
        assert_eq!(a as u128 + b as u128, u64::MAX as u128);
    }

    #[test]
    fn reveal_uses_first_block_at_or_after_target() {
        // newest first; slot 105 was skipped
        let d = slot_hashes(&[(108, 8), (107, 7), (106, 6), (104, 4), (103, 3)]);
        assert_eq!(block_hash_at_or_after(&d, 104), Some([4; 32]));
        assert_eq!(block_hash_at_or_after(&d, 105), Some([6; 32]), "skipped slot -> next block");
        assert_eq!(block_hash_at_or_after(&d, 108), Some([8; 32]));
        assert_eq!(block_hash_at_or_after(&d, 109), None, "not produced yet");
        assert_eq!(block_hash_at_or_after(&d, 100), None, "dropped off: fixed fallback");
        assert_eq!(block_hash_at_or_after(&[1, 2], 1), None);
    }

    #[test]
    fn reveal_offset_depends_on_the_block_hash() {
        let p = [9u8; 32];
        let a = reveal_offset(&p, 100, Some(&[1; 32]), 1_000_000);
        let b = reveal_offset(&p, 100, Some(&[2; 32]), 1_000_000);
        let late = reveal_offset(&p, 100, None, 1_000_000);
        assert_ne!(a, b);
        assert_ne!(a, late);
        assert_eq!(late, reveal_offset(&p, 100, None, 1_000_000));
        assert!(reveal_offset(&p, 1, None, 7) < 7);
    }
}
