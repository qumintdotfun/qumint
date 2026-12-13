//! Invariant tests: thousands of random cases per rule instead of a few hand-picked ones.
//!
//! Run with `cargo test` (they are part of the workspace, so `qumint-mainnet.sh build`
//! runs them too). No new dependencies: the random numbers come from the small
//! generator below, with fixed seeds, so every run tests exactly the same cases and a
//! failure can always be reproduced.
//!
//! What is covered here is the money math, the seal message binding, the allowlist
//! tree, the reveal shuffle and transaction sizes. What is NOT covered: the
//! instruction handlers themselves (account checks, CPI into Metaplex Core). Those
//! need the compiled program in an SVM (LiteSVM) or the devnet `qumint-prove` run.

use anchor_lang::{prelude::Pubkey, InstructionData, ToAccountMetas};
use wintermint::rules::*;
use wm_msg::{Action, SealMessage, SEAL_LEN, SIGNATURE_LEN};
use wm_seal::Seed;

// ---------- tiny deterministic random generator (splitmix64) ----------

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
    fn below(&mut self, n: u64) -> u64 {
        self.next() % n.max(1)
    }
    /// Amounts that matter: tiny, round, realistic and absurdly large.
    fn lamports(&mut self) -> u64 {
        match self.below(8) {
            0 => self.below(10),
            1 => self.below(10_000),
            2 => 890_880 + self.below(3) - 1, // around the rent minimum
            3 => self.below(100) * 1_000_000_000,
            4 => u64::MAX - self.below(10),
            5 => 1u64 << self.below(64),
            _ => self.below(5_000_000_000_000),
        }
    }
    fn bytes32(&mut self) -> [u8; 32] {
        let mut b = [0u8; 32];
        for c in b.chunks_mut(8) {
            c.copy_from_slice(&self.next().to_le_bytes());
        }
        b
    }
}

// ---------- fees: every lamport goes somewhere, nobody gets more than their cut ----------

#[test]
fn resale_split_conserves_every_lamport() {
    let mut r = Rng(1);
    for _ in 0..200_000 {
        let price = r.lamports();
        let royalty = r.below(MAX_ROYALTY_BPS as u64 + 1) as u16;
        let sale_fee = r.below(MAX_SALE_FEE_BPS as u64 + 1) as u16;
        let holder_share = r.below(BPS + 1) as u16;
        let treasury_share = r.below(BPS + 1) as u16;

        let s = split_trade(price, royalty, sale_fee, holder_share).expect("valid settings always split");
        let total = s.platform as u128 + s.creator as u128 + s.holders as u128 + s.seller as u128;
        assert_eq!(total, price as u128, "price={price} royalty={royalty} fee={sale_fee} share={holder_share}");

        // Nobody is paid more than their stated percentage (rounding always goes to the seller).
        assert!(s.platform as u128 <= price as u128 * sale_fee as u128 / BPS as u128);
        assert!((s.creator as u128 + s.holders as u128) <= price as u128 * royalty as u128 / BPS as u128);
        // With the hard caps (10% + 25%) the seller always keeps at least 65%.
        assert!(s.seller as u128 >= price as u128 * 65 / 100, "seller got {} of {price}", s.seller);

        // The platform's cut then splits between buyback/rewards and treasury, again exactly.
        let (buyback, treasury) = split_fee(s.platform, treasury_share).unwrap();
        assert_eq!(buyback as u128 + treasury as u128, s.platform as u128);
        assert!(treasury as u128 <= s.platform as u128 * treasury_share as u128 / BPS as u128);
    }
}

#[test]
fn resale_split_refuses_settings_above_100_percent() {
    assert_eq!(split_trade(1_000, 9_000, 1_001, 0), None);
    assert_eq!(split_trade(1_000, 0, 0, 10_001), None);
    assert_eq!(split_fee(1_000, 10_001), None);
    // split_mint has no explicit check; above 100% it must fail, not underflow.
    assert_eq!(split_mint(1_000, 20_000), None);
    assert_eq!(split_mint(0, 10_000), Some((0, 0)));
}

#[test]
fn mint_split_conserves_every_lamport() {
    let mut r = Rng(2);
    for _ in 0..200_000 {
        let price = r.lamports();
        let fee_bps = r.below(MAX_FEE_BPS as u64 + 1) as u16;
        let (platform, creator) = split_mint(price, fee_bps).unwrap();
        assert_eq!(platform as u128 + creator as u128, price as u128);
        assert!(creator as u128 >= price as u128 * 9 / 10, "creator keeps at least 90% under the cap");
    }
}

// ---------- holder rewards: a random history against a simple vault model ----------

/// Plays random mints, reward deposits, claims and sales against the same index/debt
/// rules the program uses, and checks the vault can always pay.
#[test]
fn holder_rewards_vault_is_always_solvent() {
    for seed in 0..300u64 {
        let mut r = Rng(1_000 + seed);
        let mut index = 0u128;
        let mut debts: Vec<u128> = vec![];
        let mut received: Vec<u64> = vec![]; // paid out so far, per NFT
        let mut fair: Vec<f64> = vec![]; // exact share with no rounding, per NFT
        let mut vault = 0u128; // reward lamports sitting in the launch account
        let (mut deposited, mut paid, mut deposits) = (0u128, 0u128, 0u64);

        // The first NFT exists before any reward can arrive (buy/distribute need minted > 0).
        debts.push(index);
        received.push(0);
        fair.push(0.0);

        for _ in 0..400 {
            match r.below(10) {
                0 | 1 => {
                    // mint: a new NFT starts at the current index
                    debts.push(index);
                    received.push(0);
                    fair.push(0.0);
                }
                2..=5 => {
                    // a sale or a pool distribution adds rewards
                    let amount = match r.below(4) { 0 => r.below(50), 1 => r.below(2_000_000), _ => r.below(40_000_000_000) };
                    let n = debts.len() as u32;
                    index = reward_index_add(index, amount, n);
                    vault += amount as u128;
                    deposited += amount as u128;
                    deposits += 1;
                    for f in fair.iter_mut() { *f += amount as f64 / n as f64; }
                }
                _ => {
                    // one NFT claims (claim_rewards, or the settle inside buy / transfer)
                    let i = r.below(debts.len() as u64) as usize;
                    let p = pending_reward(index, debts[i]);
                    assert!(vault >= p as u128, "seed {seed}: vault {vault} can't pay {p}");
                    vault -= p as u128;
                    paid += p as u128;
                    received[i] += p;
                    debts[i] = index;
                }
            }
            // At every moment the vault covers everything every NFT could claim right now.
            let owed: u128 = debts.iter().map(|d| pending_reward(index, *d) as u128).sum();
            assert!(vault >= owed, "seed {seed}: vault {vault} < owed {owed}");
        }

        // Everyone claims. What is left is rounding dust only.
        for i in 0..debts.len() {
            let p = pending_reward(index, debts[i]);
            vault -= p as u128;
            paid += p as u128;
            received[i] += p;
            debts[i] = index;
        }
        assert_eq!(deposited, paid + vault);
        // Each deposit strands under 1 lamport per NFT in the index; each claim rounds down once more.
        let bound = (deposits as u128 + 500) * debts.len() as u128;
        assert!(vault <= bound, "seed {seed}: dust {vault} over {bound}");
        // No NFT is ever paid more than its exact share, and none earns from before its mint.
        for i in 0..debts.len() {
            assert!(received[i] as f64 <= fair[i] + 1.0, "seed {seed}: NFT {i} got {} of {}", received[i], fair[i]);
        }
    }
}

#[test]
fn claiming_often_never_beats_claiming_once() {
    let mut r = Rng(7);
    for _ in 0..2_000 {
        let holders = 1 + r.below(10_000) as u32;
        let (mut index, mut eager_debt, mut eager) = (0u128, 0u128, 0u64);
        let rounds = 1 + r.below(60);
        for _ in 0..rounds {
            index = reward_index_add(index, r.below(3_000_000_000), holders);
            eager += pending_reward(index, eager_debt);
            eager_debt = index;
        }
        let lazy = pending_reward(index, 0);
        assert!(eager <= lazy);
        assert!(lazy - eager <= rounds, "claiming every time costs at most 1 lamport per claim");
    }
}

#[test]
fn reward_index_cannot_overflow_with_real_sol() {
    // Every lamport that exists (well under 700 million SOL) paid to a 1-NFT collection, 1000 times.
    let all_sol: u64 = 700_000_000 * 1_000_000_000;
    let mut index = 0u128;
    for round in 1..=1_000u128 {
        index = reward_index_add(index, all_sol, 1); // would panic on overflow
        if round == 10 {
            assert_eq!(pending_reward(index, 0), all_sol * 10, "exact with a single NFT");
        }
    }
}

// ---------- seals: a signature is good for exactly one message ----------

fn seal(b: u8) -> [u8; SEAL_LEN] {
    [b; SEAL_LEN]
}

#[test]
fn a_seal_signature_cannot_be_reused_for_anything_else() {
    let mut r = Rng(3);
    for case in 0..12u8 {
        let seed = Seed::from_bytes(r.bytes32());
        let asset = r.bytes32();
        let nonce = r.below(1_000_000);
        let action = if case % 2 == 0 {
            Action::Transfer { new_owner: r.bytes32(), next_seal: seed.seal_key(&asset, nonce + 1) }
        } else {
            Action::List { price_lamports: 1 + r.below(1_000_000_000_000), fallback_seal: seed.seal_key(&asset, nonce + 1) }
        };
        let msg = SealMessage { program_id: wintermint::ID.to_bytes(), asset, nonce, action };
        let sig = seed.sign_unguarded(&msg).unwrap();
        let key = seed.seal_key(&asset, nonce);
        assert!(seal_signed(&key, &msg, &sig));
        assert!(wm_seal::verify(&key, &msg, &sig), "client and program must agree");

        // Change any one thing and the same signature must be refused.
        let mut variants: Vec<(&str, SealMessage)> = vec![
            ("another program", SealMessage { program_id: r.bytes32(), ..msg }),
            ("another NFT", SealMessage { asset: r.bytes32(), ..msg }),
            ("next nonce", SealMessage { nonce: nonce + 1, ..msg }),
            ("previous nonce", SealMessage { nonce: nonce.wrapping_sub(1), ..msg }),
        ];
        match action {
            Action::Transfer { new_owner, next_seal } => {
                variants.push(("another recipient", SealMessage { action: Action::Transfer { new_owner: r.bytes32(), next_seal }, ..msg }));
                variants.push(("another next seal", SealMessage { action: Action::Transfer { new_owner, next_seal: seal(9) }, ..msg }));
                variants.push(("turned into a listing", SealMessage { action: Action::List { price_lamports: 1, fallback_seal: next_seal }, ..msg }));
            }
            Action::List { price_lamports, fallback_seal } => {
                variants.push(("cheaper price", SealMessage { action: Action::List { price_lamports: price_lamports - 1, fallback_seal }, ..msg }));
                variants.push(("another fallback seal", SealMessage { action: Action::List { price_lamports, fallback_seal: seal(9) }, ..msg }));
                variants.push(("turned into a transfer", SealMessage { action: Action::Transfer { new_owner: r.bytes32(), next_seal: fallback_seal }, ..msg }));
            }
        }
        for (what, other) in &variants {
            assert!(!seal_signed(&key, other, &sig), "case {case}: accepted for {what}");
        }

        // Another seal (other nonce, other asset, other seed) never accepts it.
        assert!(!seal_signed(&seed.seal_key(&asset, nonce + 1), &msg, &sig));
        assert!(!seal_signed(&seed.seal_key(&r.bytes32(), nonce), &msg, &sig));
        assert!(!seal_signed(&Seed::from_bytes(r.bytes32()).seal_key(&asset, nonce), &msg, &sig));

        // Wrong lengths and damaged signatures are refused without panicking.
        for len in [0usize, 1, 848, 850, 1_698] {
            let mut v = sig.to_vec();
            v.resize(len, 0);
            assert!(!seal_signed(&key, &msg, &v), "length {len}");
        }
        for _ in 0..60 {
            let mut bad = sig;
            bad[r.below(SIGNATURE_LEN as u64) as usize] ^= 1 << r.below(8);
            assert!(!seal_signed(&key, &msg, &bad), "case {case}: a flipped bit was accepted");
        }
        assert!(!seal_signed(&key, &msg, &[0u8; SIGNATURE_LEN]));
        assert!(!seal_signed(&key, &msg, &[0xFF; SIGNATURE_LEN]));
    }
}

#[test]
fn message_bytes_round_trip_and_never_collide() {
    let mut r = Rng(4);
    let mut seen = std::collections::HashSet::new();
    for i in 0..20_000u32 {
        let mut next = [0u8; SEAL_LEN];
        next[..32].copy_from_slice(&r.bytes32());
        let action = if i % 2 == 0 {
            Action::Transfer { new_owner: r.bytes32(), next_seal: next }
        } else {
            Action::List { price_lamports: r.lamports().max(1), fallback_seal: next }
        };
        let msg = SealMessage { program_id: r.bytes32(), asset: r.bytes32(), nonce: r.next(), action };
        let mut buf = [0u8; wm_msg::MAX_MESSAGE_LEN];
        let n = msg.encode(&mut buf);
        assert_eq!(SealMessage::decode(&buf[..n]), Some(msg));
        assert!(seen.insert(msg.digest()), "two different messages share a digest");
    }
}

#[test]
fn a_seal_is_never_reinstalled_and_listings_need_a_price() {
    let cur = seal(1);
    assert!(!action_is_sane(&cur, &Action::Transfer { new_owner: [0; 32], next_seal: cur }));
    assert!(!action_is_sane(&cur, &Action::List { price_lamports: 5, fallback_seal: cur }));
    assert!(!action_is_sane(&cur, &Action::List { price_lamports: 0, fallback_seal: seal(2) }));
    assert!(action_is_sane(&cur, &Action::List { price_lamports: u64::MAX, fallback_seal: seal(2) }));
}

// ---------- allowlist ----------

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
        if (i ^ 1) < lv.len() {
            out.push(lv[i ^ 1]);
        }
        i /= 2;
    }
    out
}

#[test]
fn allowlist_only_admits_listed_wallets_at_their_allowance() {
    let mut r = Rng(5);
    for round in 0..40 {
        let n = 1 + r.below(400) as usize;
        let list: Vec<([u8; 32], u16)> = (0..n).map(|_| (r.bytes32(), 1 + r.below(20) as u16)).collect();
        let leaves: Vec<[u8; 32]> = list.iter().map(|(w, a)| allowlist_leaf(w, *a)).collect();
        let lv = tree(&leaves);
        let root = lv.last().unwrap()[0];
        for (w, a) in list.iter().step_by(1 + n / 25) {
            let pf = proof(&lv, &allowlist_leaf(w, *a));
            assert!(merkle_verify(&root, &allowlist_leaf(w, *a), &pf), "round {round}");
            assert!(!merkle_verify(&root, &allowlist_leaf(w, a + 1), &pf), "bigger allowance");
            assert!(!merkle_verify(&root, &allowlist_leaf(&r.bytes32(), *a), &pf), "stranger");
            if !pf.is_empty() {
                assert!(!merkle_verify(&root, &allowlist_leaf(w, *a), &pf[..pf.len() - 1]), "short proof");
                let mut bad = pf.clone();
                bad[0][0] ^= 1;
                assert!(!merkle_verify(&root, &allowlist_leaf(w, *a), &bad), "damaged proof");
            }
        }
    }
    // Leaves and inner nodes are hashed with different first bytes (0x00 / 0x01), and the
    // program always builds the leaf itself from (wallet, allowance), so an inner node of
    // the tree can't be passed off as a wallet.
    let (a, b) = ([3u8; 32], [4u8; 32]);
    assert_ne!(merkle_parent(&a, &b), allowlist_leaf(&a, u16::from_le_bytes([b[0], b[1]])));
    // The all-zero root means "allowlist off" in the program; no real tree may produce it by accident.
    assert_ne!(allowlist_leaf(&[0; 32], 0), [0u8; 32]);
}

// ---------- reveal shuffle ----------

fn slot_hashes(slots_newest_first: &[u64]) -> Vec<u8> {
    let mut d = (slots_newest_first.len() as u64).to_le_bytes().to_vec();
    for s in slots_newest_first {
        d.extend_from_slice(&s.to_le_bytes());
        d.extend_from_slice(&[(*s % 251) as u8; 32]);
    }
    d
}

#[test]
fn reveal_block_matches_a_plain_search() {
    let mut r = Rng(6);
    for _ in 0..20_000 {
        // a run of recent slots with some skipped, newest first
        let mut slot = 1_000 + r.below(1_000);
        let mut slots = vec![];
        for _ in 0..(1 + r.below(40)) {
            slots.push(slot);
            slot -= 1 + r.below(3).min(slot - 1);
            if slot <= 1 { break; }
        }
        let target = slots.last().unwrap().saturating_sub(3) + r.below(50);
        let got = block_hash_at_or_after(&slot_hashes(&slots), target);
        let reaches_back = *slots.last().unwrap() <= target;
        let want = slots.iter().filter(|s| **s >= target).min().filter(|_| reaches_back).map(|s| [(*s % 251) as u8; 32]);
        assert_eq!(got, want, "slots={slots:?} target={target}");
    }
    // Damaged or short sysvar data never panics.
    for len in 0..100 {
        let _ = block_hash_at_or_after(&vec![0xFF; len], 5);
    }
}

/// KNOWN ISSUE (see the findings note). When the target slot was skipped and the next
/// block is the one running `finalize_reveal`, the sysvar holds nothing at or after the
/// target yet. The rule answers `None`, exactly as it does for "too old, dropped off",
/// so the handler falls back to the fixed "late" shuffle, which is knowable in advance,
/// although a real block hash is one slot away. This test pins today's behaviour; when
/// the rule learns to say "not yet", change the expectation.
#[test]
fn skipped_target_slot_waits_instead_of_reading_as_late() {
    let target = 105;
    let now_sees = slot_hashes(&[104, 103, 102]); // slot 105 was skipped; we are in slot 106
    let one_slot_later = slot_hashes(&[106, 104, 103, 102]);
    assert_eq!(block_hash_at_or_after(&now_sees, target), None);
    // Fixed Dec 10: finalize_reveal refuses (TooEarly) while the newest recorded block is older than
    // the target, so the predictable "late" tag can't be used in this window.
    assert!(newest_slot(&now_sees).unwrap() < target, "finalize_reveal must say TooEarly here");
    assert!(newest_slot(&one_slot_later).unwrap() >= target);
    assert!(block_hash_at_or_after(&one_slot_later, target).is_some(), "a real hash exists a moment later");
    let p = [9u8; 32];
    assert_ne!(
        reveal_offset(&p, target, None, 10_000),
        reveal_offset(&p, target, block_hash_at_or_after(&one_slot_later, target).as_ref(), 10_000),
        "so the two moments give different shuffles"
    );
}

#[test]
fn reveal_gives_every_nft_a_different_file() {
    let mut r = Rng(8);
    for _ in 0..300 {
        let files = 1 + r.below(3_000) as u32;
        let offset = reveal_offset(&r.bytes32(), r.next(), Some(&r.bytes32()), files);
        assert!(offset < files);
        let mut seen = vec![false; files as usize + 1];
        for n in 1..=files {
            let f = wintermint::revealed_file(n, offset, files);
            assert!(f >= 1 && f <= files && !seen[f as usize]);
            seen[f as usize] = true;
        }
    }
    // extremes don't overflow
    assert!(wintermint::revealed_file(u32::MAX, u32::MAX, u32::MAX) >= 1);
    assert_eq!(wintermint::number_from_name("Odd #1 Name #42"), Some(42));
    assert_eq!(wintermint::number_from_name("No number"), None);
}

// ---------- transaction sizes ----------

const TX_LIMIT: usize = 1232;

/// Bytes of a legacy transaction with one instruction.
fn tx_size(signers: usize, metas: &[anchor_lang::prelude::AccountMeta], data_len: usize) -> usize {
    let mut keys: Vec<Pubkey> = metas.iter().map(|m| m.pubkey).collect();
    keys.push(wintermint::ID);
    keys.sort();
    keys.dedup();
    let short = |n: usize| if n < 128 { 1 } else { 2 }; // compact-u16 length prefix
    1 + 64 * signers + 3 + 1 + 32 * keys.len() + 32 + 1 + 1 + short(metas.len()) + metas.len() + short(data_len) + data_len
}

fn k(i: u8) -> Pubkey {
    Pubkey::new_from_array([i; 32])
}

fn allowlist_mint_size(proof_len: usize) -> usize {
    let m = wintermint::accounts::MintSealed {
        minter: k(1), platform: k(2), launch: k(3), collection: k(4), asset: k(5), seal: k(6), authority: k(7),
        creator: k(8), buyback: k(9), treasury: k(10), wallet_mints: k(11), mpl_core: k(12), system_program: k(13),
    };
    let metas = wintermint::accounts::MintAllowlist { m, allowlist: k(14), allowlist_mints: k(15) }.to_account_metas(None);
    let data = wintermint::instruction::MintAllowlist { initial_seal: [0; SEAL_LEN], allowance: 1, proof: vec![[0; 32]; proof_len] }.data();
    tx_size(2, &metas, data.len()) // minter + the new asset keypair sign
}

#[test]
fn allowlist_mint_fits_in_one_transaction() {
    let fits: Vec<usize> = (0..=MAX_PROOF_LEN).filter(|n| allowlist_mint_size(*n) <= TX_LIMIT).collect();
    let deepest = *fits.last().unwrap();
    println!("allowlist mint: {} bytes with no proof, {} per proof step; deepest proof that fits = {deepest} (about {} wallets)",
        allowlist_mint_size(0), allowlist_mint_size(1) - allowlist_mint_size(0), 1u64 << deepest);
    // A 4,096-wallet allowlist (12 steps) must fit with room for a priority-fee instruction (about 60 bytes).
    assert!(allowlist_mint_size(12) + 60 <= TX_LIMIT, "{} bytes", allowlist_mint_size(12));
    // Fixed Dec 10: MAX_PROOF_LEN is 13 (8,192 wallets), so every proof the program accepts can be
    // sent, with room left for a priority-fee instruction.
    assert_eq!(MAX_PROOF_LEN, 13);
    assert_eq!(deepest, MAX_PROOF_LEN);
    assert!(allowlist_mint_size(MAX_PROOF_LEN) + 60 <= TX_LIMIT, "{} bytes", allowlist_mint_size(MAX_PROOF_LEN));
}

#[test]
fn buy_and_public_mint_leave_room_for_a_priority_fee() {
    let buy = wintermint::accounts::Buy {
        buyer: k(1), platform: k(2), launch: k(3), seal: k(4), asset: k(5), collection: k(6), seller: k(7),
        creator: k(8), buyback: k(9), treasury: k(10), authority: k(11), mpl_core: k(12), system_program: k(13),
    }
    .to_account_metas(None);
    let data = wintermint::instruction::Buy { expected_nonce: u64::MAX, max_price: u64::MAX, buyer_seal: [0; SEAL_LEN] }.data();
    assert!(tx_size(1, &buy, data.len()) + 60 <= TX_LIMIT);

    let mint = wintermint::accounts::MintSealed {
        minter: k(1), platform: k(2), launch: k(3), collection: k(4), asset: k(5), seal: k(6), authority: k(7),
        creator: k(8), buyback: k(9), treasury: k(10), wallet_mints: k(11), mpl_core: k(12), system_program: k(13),
    }
    .to_account_metas(None);
    let data = wintermint::instruction::MintSealed { initial_seal: [0; SEAL_LEN] }.data();
    assert!(tx_size(2, &mint, data.len()) + 60 <= TX_LIMIT);
}
