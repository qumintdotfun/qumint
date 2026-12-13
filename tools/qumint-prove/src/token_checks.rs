//! Section 12: QUMINT token features on devnet, with a stand-in SPL token.
//! Seal Vault, fee waiver, and the QUMINT rewards pool.
//!
//! For 12f (waiver applies after the wait) the program must be built with
//! `--features devnet-short-delay` (30 s wait) and the run started with QUMINT_SHORT_DELAY=1.
//! Otherwise 12f is skipped and logged.

use super::*;
use wm_msg::{VaultAction, VaultMessage};

const TOKEN_PROGRAM: &str = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const ATA_PROGRAM: &str = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const DECIMALS: u8 = 6;
const ONE: u64 = 1_000_000; // one whole token
// Errors (6000 + index in WmError).
const E_MINT_LOCKED: &str = "0x1788";
const E_NOT_SOLD_OUT: &str = "0x178b";
const E_BAD_SIGNATURE: &str = "0x1776";
const E_WRONG_RECIPIENT: &str = "0x1778";
const E_NOT_ALLOWED: &str = "0x177c";

fn tok() -> Pubkey { Pubkey::from_str(TOKEN_PROGRAM).unwrap() }
fn atap() -> Pubkey { Pubkey::from_str(ATA_PROGRAM).unwrap() }
fn ata(owner: &Pubkey, mint: &Pubkey) -> Pubkey { pda(&atap(), &[owner.as_ref(), tok().as_ref(), mint.as_ref()]) }
fn rs(k: Pubkey) -> AccountMeta { AccountMeta::new_readonly(k, true) }

fn ix_create_mint(payer: &Pubkey, mint: &Pubkey, lamports: u64) -> [Instruction; 2] {
    let mut d = 0u32.to_le_bytes().to_vec();
    d.extend_from_slice(&lamports.to_le_bytes());
    d.extend_from_slice(&82u64.to_le_bytes());
    d.extend_from_slice(tok().as_ref());
    let create = Instruction { program_id: system_id(), accounts: vec![ws(*payer), ws(*mint)], data: d };
    let mut d = vec![20u8, DECIMALS];
    d.extend_from_slice(payer.as_ref());
    d.push(0);
    let init = Instruction { program_id: tok(), accounts: vec![w(*mint)], data: d };
    [create, init]
}
fn ix_create_ata(payer: &Pubkey, owner: &Pubkey, mint: &Pubkey) -> Instruction {
    Instruction { program_id: atap(), accounts: vec![ws(*payer), w(ata(owner, mint)), r(*owner), r(*mint), r(system_id()), r(tok())], data: vec![1] }
}
fn ix_mint_to(mint: &Pubkey, to: &Pubkey, auth: &Pubkey, amount: u64) -> Instruction {
    let mut d = vec![7u8];
    d.extend_from_slice(&amount.to_le_bytes());
    Instruction { program_id: tok(), accounts: vec![w(*mint), w(*to), rs(*auth)], data: d }
}
/// Plain SPL transfer (tag 3): used to show the owner's wallet key can't move vault tokens.
fn ix_spl_transfer(from: &Pubkey, to: &Pubkey, auth: &Pubkey, amount: u64) -> Instruction {
    let mut d = vec![3u8];
    d.extend_from_slice(&amount.to_le_bytes());
    Instruction { program_id: tok(), accounts: vec![w(*from), w(*to), rs(*auth)], data: d }
}

/// SPL SetAuthority (tag 6), AccountOwner (2): hands a token account to another key.
fn ix_set_account_owner(acct: &Pubkey, cur: &Pubkey, new_owner: &Pubkey) -> Instruction {
    let mut d = vec![6u8, 2, 1];
    d.extend_from_slice(new_owner.as_ref());
    Instruction { program_id: tok(), accounts: vec![w(*acct), rs(*cur)], data: d }
}
fn ix_set_config(p: &Pubkey, d: &Pdas, admin: &Pubkey, mint: &Pubkey, tiers: [(u64, u16); 2]) -> Instruction {
    let mut data = disc("set_token_config").to_vec();
    for (a, f) in tiers { data.extend_from_slice(&a.to_le_bytes()); data.extend_from_slice(&f.to_le_bytes()); }
    Instruction { program_id: *p, accounts: vec![ws(*admin), r(d.platform), w(pda(p, &[b"token"])), r(*mint), r(system_id())], data }
}
fn vault_addr(p: &Pubkey, opener: &Pubkey, id: &[u8; 32]) -> Pubkey { pda(p, &[b"vault", opener.as_ref(), id]) }
fn ix_vault_open(p: &Pubkey, owner: &Pubkey, mint: &Pubkey, id: &[u8; 32], seal: &[u8; SEAL_LEN]) -> Instruction {
    let v = vault_addr(p, owner, id);
    let mut data = disc("vault_open").to_vec();
    data.extend_from_slice(id);
    data.extend_from_slice(seal);
    Instruction { program_id: *p, accounts: vec![ws(*owner), r(pda(p, &[b"token"])), r(*mint), w(v), w(ata(&v, mint)), r(tok()), r(atap()), r(system_id())], data }
}
fn ix_vault_deposit(p: &Pubkey, who: &Pubkey, mint: &Pubkey, v: &Pubkey, amount: u64) -> Instruction {
    let mut data = disc("vault_deposit").to_vec();
    data.extend_from_slice(&amount.to_le_bytes());
    Instruction { program_id: *p, accounts: vec![rs(*who), w(*v), r(*mint), w(ata(who, mint)), w(ata(v, mint)), r(tok())], data }
}
fn encode_vault_action(out: &mut Vec<u8>, a: &VaultAction) {
    match a {
        VaultAction::Withdraw { amount, recipient, next_seal } => {
            out.push(0); out.extend_from_slice(&amount.to_le_bytes()); out.extend_from_slice(recipient); out.extend_from_slice(next_seal);
        }
        VaultAction::SetLock { lock_until, next_seal } => {
            out.push(1); out.extend_from_slice(&lock_until.to_le_bytes()); out.extend_from_slice(next_seal);
        }
    }
}
fn ix_vault_stage(p: &Pubkey, payer: &Pubkey, v: &Pubkey, nonce: u64, a: &VaultAction, sig: &[u8]) -> Instruction {
    let mut data = disc("vault_stage").to_vec();
    data.extend_from_slice(&nonce.to_le_bytes());
    encode_vault_action(&mut data, a);
    data.extend_from_slice(&(sig.len() as u32).to_le_bytes());
    data.extend_from_slice(sig);
    let intent = pda(p, &[b"vintent", v.as_ref(), payer.as_ref()]);
    Instruction { program_id: *p, accounts: vec![ws(*payer), r(*v), w(intent), r(system_id())], data }
}
fn ix_vault_execute(p: &Pubkey, executor: &Pubkey, intent_payer: &Pubkey, v: &Pubkey, mint: &Pubkey, recipient: &Pubkey) -> Instruction {
    let intent = pda(p, &[b"vintent", v.as_ref(), intent_payer.as_ref()]);
    Instruction {
        program_id: *p,
        accounts: vec![ws(*executor), w(intent), w(*intent_payer), w(*v), r(*mint), w(ata(v, mint)), r(*recipient), w(ata(recipient, mint)), r(tok()), r(atap()), r(system_id())],
        data: disc("vault_execute").to_vec(),
    }
}
fn ix_vault_close_intent(p: &Pubkey, closer: &Pubkey, intent_payer: &Pubkey, v: &Pubkey) -> Instruction {
    let intent = pda(p, &[b"vintent", v.as_ref(), intent_payer.as_ref()]);
    Instruction { program_id: *p, accounts: vec![rs(*closer), w(intent), w(*intent_payer), r(*v)], data: disc("vault_close_intent").to_vec() }
}
fn ix_rewards_open(p: &Pubkey, d: &Pdas, admin: &Pubkey, mint: &Pubkey, collection: &Pubkey) -> Instruction {
    let launch = pda(p, &[b"launch", collection.as_ref()]);
    let rw = pda(p, &[b"trewards", launch.as_ref()]);
    Instruction { program_id: *p, accounts: vec![ws(*admin), r(d.platform), r(pda(p, &[b"token"])), r(*mint), r(launch), w(rw), w(ata(&rw, mint)), r(tok()), r(atap()), r(system_id())], data: disc("token_rewards_open").to_vec() }
}
fn ix_rewards_deposit(p: &Pubkey, who: &Pubkey, mint: &Pubkey, collection: &Pubkey, amount: u64) -> Instruction {
    let launch = pda(p, &[b"launch", collection.as_ref()]);
    let rw = pda(p, &[b"trewards", launch.as_ref()]);
    let mut data = disc("token_rewards_deposit").to_vec();
    data.extend_from_slice(&amount.to_le_bytes());
    Instruction { program_id: *p, accounts: vec![rs(*who), r(launch), w(rw), r(*mint), w(ata(who, mint)), w(ata(&rw, mint)), r(tok())], data }
}
fn ix_rewards_claim(p: &Pubkey, payer: &Pubkey, mint: &Pubkey, asset: &Pubkey, collection: &Pubkey, owner: &Pubkey) -> Instruction {
    let launch = pda(p, &[b"launch", collection.as_ref()]);
    let rw = pda(p, &[b"trewards", launch.as_ref()]);
    let seal = pda(p, &[b"seal", asset.as_ref()]);
    Instruction {
        program_id: *p,
        accounts: vec![ws(*payer), r(seal), r(*asset), r(launch), r(rw), r(*mint), w(ata(&rw, mint)), w(pda(p, &[b"tclaim", seal.as_ref()])), r(*owner), w(ata(owner, mint)), r(tok()), r(atap()), r(system_id())],
        data: disc("token_rewards_claim").to_vec(),
    }
}

fn token_balance(c: &Ctx, acct: &Pubkey) -> u64 {
    c.rpc.get_account_data(acct).ok().and_then(|d| d.get(64..72).map(|b| u64::from_le_bytes(b.try_into().unwrap()))).unwrap_or(0)
}
fn vault_owner_nonce(c: &Ctx, v: &Pubkey) -> Option<(Pubkey, u64)> {
    let d = c.rpc.get_account_data(v).ok()?;
    // layout: disc 8 | id 32 | opener 32 | owner 32 | mint 32 | seal | nonce
    let owner = Pubkey::new_from_array(d.get(72..104)?.try_into().ok()?);
    let off = 8 + 32 + 32 + 32 + 32 + SEAL_LEN;
    Some((owner, u64::from_le_bytes(d.get(off..off + 8)?.try_into().ok()?)))
}
fn now_secs() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}
fn vault_sign(h: &mut Holder, p: &Pubkey, v: &Pubkey, nonce: u64, action: VaultAction) -> Vec<u8> {
    let msg = VaultMessage { program_id: p.to_bytes(), vault: v.to_bytes(), nonce, action };
    h.guard.sign_vault(&h.seed, &msg).expect("vault seal signing refused").to_vec()
}
fn new_id() -> [u8; 32] { Keypair::new().pubkey().to_bytes() }
fn refused(r: &Result<String, String>, code: &str) -> (bool, String) {
    (r.as_ref().err().map(|e| e.contains(code)).unwrap_or(false), r.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()))
}

#[allow(clippy::too_many_arguments)]
pub fn run(c: &mut Ctx, program: &Pubkey, d: &Pdas, seller: &Keypair, buyer: &Keypair, seller_h: &mut Holder, buyer_h: &mut Holder, rc: &Pubkey) {
    let p = *program;
    let ex = |s: &str| format!("https://explorer.solana.com/tx/{s}?cluster=devnet");
    c.log("\n-- 12. QUMINT: Seal Vault, fee waiver, QUMINT rewards (stand-in token) --");

    // Setup: a stand-in token, both wallets get some.
    let mint_kp = Keypair::new();
    let mint = mint_kp.pubkey();
    let rent = c.rpc.get_minimum_balance_for_rent_exemption(82).unwrap_or(1_500_000);
    let [m1, m2] = ix_create_mint(&seller.pubkey(), &mint, rent);
    let res = c.send(&[m1, m2, ix_create_ata(&seller.pubkey(), &seller.pubkey(), &mint), ix_create_ata(&seller.pubkey(), &buyer.pubkey(), &mint),
        ix_mint_to(&mint, &ata(&seller.pubkey(), &mint), &seller.pubkey(), 2_000_000 * ONE),
        ix_mint_to(&mint, &ata(&buyer.pubkey(), &mint), &seller.pubkey(), 2_000_000 * ONE)], seller, &[&mint_kp]);
    if let Err(e) = res { c.log(format!("setup: stand-in token failed: {}", short(&e))); return; }
    c.log(format!("stand-in token {mint}"));

    let tiers = [(250_000 * ONE, 75u16), (1_000_000 * ONE, 0u16)];
    let r = c.send(&[ix_set_config(&p, d, &buyer.pubkey(), &mint, tiers)], buyer, &[]);
    c.check("12a a stranger can't set the token config", r.is_err(), r.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));
    let r = c.send(&[ix_set_config(&p, d, &seller.pubkey(), &mint, tiers)], seller, &[]);
    c.check("12b admin sets the token mint and waiver tiers (250k -> 0.75%, 1M -> 0%)", r.is_ok(), r.as_ref().map(|s| ex(s)).unwrap_or_else(|e| short(e)));
    let other = Keypair::new();
    let [o1, o2] = ix_create_mint(&seller.pubkey(), &other.pubkey(), rent);
    let r = c.send(&[o1, o2, ix_set_config(&p, d, &seller.pubkey(), &other.pubkey(), tiers)], seller, &[&other]);
    let (ok, det) = refused(&r, E_MINT_LOCKED);
    c.check("12c the mint is locked: the admin can't swap in another token", ok, det);

    // Vault A: buyer's.
    let id_a = new_id();
    let va = vault_addr(&p, &buyer.pubkey(), &id_a);
    let r = c.send(&[ix_vault_open(&p, &buyer.pubkey(), &mint, &id_a, &buyer_h.seal(&va, 0)),
        ix_vault_deposit(&p, &buyer.pubkey(), &mint, &va, 1_200_000 * ONE)], buyer, &[]);
    let vb = token_balance(c, &ata(&va, &mint));
    c.check("12d buyer opens a Seal Vault and deposits 1.2M", r.is_ok() && vb == 1_200_000 * ONE, format!("vault holds {} {}", vb / ONE, r.as_ref().err().map(|e| short(e)).unwrap_or_default()));

    let r = c.send(&[ix_spl_transfer(&ata(&va, &mint), &ata(&buyer.pubkey(), &mint), &buyer.pubkey(), ONE)], buyer, &[]);
    c.check("12e the owner's wallet key alone can't move vault tokens", r.is_err(), r.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));

    // Waiver: a launch at 0.01 SOL, the buyer mints with its vault attached.
    let wcol = Keypair::new();
    let wc = wcol.pubkey();
    let price = LAMPORTS_PER_SOL / 100;
    let res = c.send(&[ix_create_launch(&p, d, &seller.pubkey(), &wc, "waiver proof", "https://example.org/w.json", price, 10, 500, 0)], seller, &[&wcol]);
    if let Err(e) = res { c.log(format!("setup: waiver launch failed: {}", short(&e))); return; }
    let config = pda(&p, &[b"token"]);
    // P4: the creator always gets price - 1.5%. A minter whose own vault lowers the fee pays
    // that much less; the fee wallets get the lower fee. Measures creator, fee wallets and minter.
    let fees = |c: &Ctx| c.rpc.get_balance(&d.treasury).unwrap_or(0) as i128 + c.rpc.get_balance(&d.dev).unwrap_or(0) as i128;
    let bal = |c: &Ctx, k: &Pubkey| c.rpc.get_balance(k).unwrap_or(0) as i128;
    let measure = |c: &Ctx, ix: Instruction, who: &Keypair, a: &Keypair| -> (Result<String, String>, i128, i128, i128) {
        let (s0, f0, m0) = (bal(c, &seller.pubkey()), fees(c), bal(c, &who.pubkey()));
        let res = c.send(&[ix], who, &[a]);
        let (s1, f1, m1) = (bal(c, &seller.pubkey()), fees(c), bal(c, &who.pubkey()));
        // the seller is also the creator: when it mints, its own spend is in s1 - s0 too
        (res, s1 - s0, f1 - f0, m0 - m1)
    };
    let mint_with = |c: &Ctx, who: &Keypair, h: &Holder, vault: &Pubkey| -> (Result<String, String>, i128, i128, i128) {
        let a = Keypair::new();
        let mut ix = ix_mint_sealed(&p, d, &who.pubkey(), &wc, &a.pubkey(), &seller.pubkey(), &h.seal(&a.pubkey(), 0));
        ix.accounts.push(AccountMeta::new_readonly(config, false));
        ix.accounts.push(AccountMeta::new_readonly(*vault, false));
        measure(c, ix, who, &a)
    };
    let err = |r: &Result<String, String>| r.as_ref().err().map(|e| short(e)).unwrap_or_default();
    let to_creator = price as i128 * 9_850 / 10_000;
    let full_fee = price as i128 * 150 / 10_000;
    let (r, got, fee, paid_fresh) = mint_with(c, buyer, buyer_h, &va);
    c.check("12f a fresh deposit doesn't count yet: creator +98.5%, fee wallets +1.5%", r.is_ok() && got == to_creator && fee == full_fee,
        format!("creator +{got} (want {to_creator}), fees +{fee} (want {full_fee}) {}", err(&r)));

    if std::env::var("QUMINT_SHORT_DELAY").is_ok() {
        c.log("waiting 35 s for the deposit to count (devnet-short-delay build)...");
        std::thread::sleep(std::time::Duration::from_secs(35));
        let (r, got, fee, paid) = mint_with(c, buyer, buyer_h, &va);
        c.check("12g after the wait, 1M+ vaulted: creator still +98.5%, fee wallets +0", r.is_ok() && got == to_creator && fee == 0,
            format!("creator +{got} (want {to_creator}), fees +{fee} (want 0) {}", err(&r)));
        c.check("12g2 the discount goes to the minter: it pays exactly the 1.5% less", r.is_ok() && paid_fresh - paid == full_fee,
            format!("minter paid {paid} vs {paid_fresh} without the discount: saved {} (want {full_fee})", paid_fresh - paid));
        // Allowlist mint with the vault attached: same rule at the allowlist price.
        let acol = Keypair::new();
        let ac = acol.pubkey();
        let leaves = [al_leaf(&buyer.pubkey(), 3), al_leaf(&Pubkey::new_unique(), 1)];
        let (root, proof) = al_tree(&leaves, &leaves[0]);
        let al_price = LAMPORTS_PER_SOL / 200;
        let res = c.send(&[
            ix_create_launch(&p, d, &seller.pubkey(), &ac, "allowlist waiver proof", "https://example.org/aw.json", price, 10, 500, 0),
            ix_set_mint_rules(&p, &seller.pubkey(), &ac, now_secs() + 3600, 5),
            ix_set_allowlist(&p, &seller.pubkey(), &ac, root, 0, al_price),
        ], seller, &[&acol]);
        if let Err(e) = res { c.log(format!("setup: allowlist waiver launch failed: {}", short(&e))); } else {
            let al_mint = |c: &Ctx, vault: Option<&Pubkey>| {
                let a = Keypair::new();
                let mut ix = ix_mint_allowlist(&p, d, &buyer.pubkey(), &ac, &a.pubkey(), &seller.pubkey(), &buyer_h.seal(&a.pubkey(), 0), 3, &proof);
                if let Some(v) = vault { ix.accounts.push(AccountMeta::new_readonly(config, false)); ix.accounts.push(AccountMeta::new_readonly(*v, false)); }
                measure(c, ix, buyer, &a)
            };
            let al_creator = al_price as i128 * 9_850 / 10_000;
            let al_fee = al_price as i128 * 150 / 10_000;
            // first allowlist mint creates the wallet's counter (rent): warm up so the next two compare like for like
            let _ = al_mint(c, None);
            let (r0, got0, fee0, paid0) = al_mint(c, None);
            c.check("12g3 allowlist mint without a vault: creator +98.5%, fees +1.5%", r0.is_ok() && got0 == al_creator && fee0 == al_fee,
                format!("creator +{got0} (want {al_creator}), fees +{fee0} (want {al_fee}) {}", err(&r0)));
            let (r1, got1, fee1, paid1) = al_mint(c, Some(&va));
            c.check("12g4 allowlist mint with the matured vault: creator same, fees 0, minter saves 1.5%",
                r1.is_ok() && got1 == al_creator && fee1 == 0 && paid0 - paid1 == al_fee,
                format!("creator +{got1}, fees +{fee1}, saved {} (want {al_fee}) {}", paid0 - paid1, err(&r1)));
        }
    } else {
        c.log("[SKIP] 12g/12g2/12g3/12g4 need a devnet-short-delay build and QUMINT_SHORT_DELAY=1");
    }
    // The seller mints with the buyer's vault attached: not theirs, so the fee wallets still get 1.5%.
    let (r, _, fee, _) = mint_with(c, seller, seller_h, &va);
    c.check("12h someone else's vault gives no discount", r.is_ok() && fee == full_fee, format!("fee wallets +{fee} (want {full_fee}) {}", err(&r)));

    // Seal-signed withdraw: 200k back to the buyer.
    let act = VaultAction::Withdraw { amount: 200_000 * ONE, recipient: buyer.pubkey().to_bytes(), next_seal: buyer_h.seal(&va, 1) };
    let sig = vault_sign(buyer_h, &p, &va, 0, act);
    let stage = ix_vault_stage(&p, &buyer.pubkey(), &va, 0, &act, &sig);
    let size = c.tx_size(std::slice::from_ref(&stage), buyer, &[]);
    c.check("12i vault_stage fits in one transaction", size > 0 && size <= 1232, format!("{size} of 1232 bytes"));
    let bad = { let mut s = sig.clone(); s[100] ^= 1; s };
    let r = c.send(&[ix_vault_stage(&p, &buyer.pubkey(), &va, 0, &act, &bad)], buyer, &[]);
    let (ok, det) = refused(&r, E_BAD_SIGNATURE);
    c.check("12j a damaged seal signature is refused", ok, det);
    let b0 = token_balance(c, &ata(&buyer.pubkey(), &mint));
    let r = c.send(&[stage], buyer, &[]).and_then(|_| c.send(&[ix_vault_execute(&p, &seller.pubkey(), &buyer.pubkey(), &va, &mint, &buyer.pubkey())], seller, &[]));
    let b1 = token_balance(c, &ata(&buyer.pubkey(), &mint));
    c.check("12k seal-signed withdraw: 200k back to the owner (anyone can send step 2)", r.is_ok() && b1 - b0 == 200_000 * ONE, format!("+{} {}", (b1 - b0) / ONE, r.as_ref().err().map(|e| short(e)).unwrap_or_default()));

    // Rescue: move the vault to a new owner wallet without moving tokens.
    let rescue = Keypair::new().pubkey();
    let act = VaultAction::Withdraw { amount: 0, recipient: rescue.to_bytes(), next_seal: buyer_h.seal(&va, 2) };
    let sig = vault_sign(buyer_h, &p, &va, 1, act);
    // two transactions, like the site: the 849-byte signature fills the stage tx on its own
    let r = c.send(&[ix_vault_stage(&p, &buyer.pubkey(), &va, 1, &act, &sig)], buyer, &[])
        .and_then(|_| c.send(&[ix_vault_execute(&p, &buyer.pubkey(), &buyer.pubkey(), &va, &mint, &rescue)], buyer, &[]));
    let st = vault_owner_nonce(c, &va);
    c.check("12l the seal moves the vault to a new wallet (drained-wallet rescue)", r.is_ok() && st == Some((rescue, 2)), format!("{st:?} {}", r.as_ref().err().map(|e| short(e)).unwrap_or_default()));

    // Vault B: seller's, locked for an hour; a withdraw is then refused.
    let id_b = new_id();
    let vbk = vault_addr(&p, &seller.pubkey(), &id_b);
    let r = c.send(&[ix_vault_open(&p, &seller.pubkey(), &mint, &id_b, &seller_h.seal(&vbk, 0)), ix_vault_deposit(&p, &seller.pubkey(), &mint, &vbk, 10 * ONE)], seller, &[]);
    let until = now_secs() + 3600;
    let act = VaultAction::SetLock { lock_until: until, next_seal: seller_h.seal(&vbk, 1) };
    let r = r.and_then(|_| {
        let sig = vault_sign(seller_h, &p, &vbk, 0, act);
        c.send(&[ix_vault_stage(&p, &seller.pubkey(), &vbk, 0, &act, &sig)], seller, &[])
    }).and_then(|_| c.send(&[ix_vault_execute(&p, &seller.pubkey(), &seller.pubkey(), &vbk, &mint, &seller.pubkey())], seller, &[]));
    c.check("12m seal-signed lock for 1 hour", r.is_ok(), r.as_ref().map(|s| ex(s)).unwrap_or_else(|e| short(e)));
    let act = VaultAction::Withdraw { amount: ONE, recipient: seller.pubkey().to_bytes(), next_seal: seller_h.seal(&vbk, 2) };
    let sig = vault_sign(seller_h, &p, &vbk, 1, act);
    let vb0 = token_balance(c, &ata(&vbk, &mint));
    let r = c.send(&[ix_vault_stage(&p, &seller.pubkey(), &vbk, 1, &act, &sig)], seller, &[])
        .and_then(|_| c.send(&[ix_vault_execute(&p, &seller.pubkey(), &seller.pubkey(), &vbk, &mint, &seller.pubkey())], seller, &[]));
    let vb1 = token_balance(c, &ata(&vbk, &mint));
    let st = vault_owner_nonce(c, &vbk);
    // A signed action is always consumable (a seal key signs once): refused = seal rotates, nothing moves.
    c.check("12n a locked vault refuses withdrawals (nothing moves, seal rotates)", r.is_ok() && vb1 == vb0 && st == Some((seller.pubkey(), 2)), format!("{vb0}->{vb1} {st:?} {}", r.as_ref().err().map(|e| short(e)).unwrap_or_default()));
    let act = VaultAction::SetLock { lock_until: until + 60, next_seal: seller_h.seal(&vbk, 3) };
    let sig = vault_sign(seller_h, &p, &vbk, 2, act);
    let r = c.send(&[ix_vault_stage(&p, &seller.pubkey(), &vbk, 2, &act, &sig)], seller, &[])
        .and_then(|_| c.send(&[ix_vault_close_intent(&p, &seller.pubkey(), &seller.pubkey(), &vbk)], seller, &[]));
    // A live intent holds a published seal signature: it can't be closed, only finished with execute.
    let (ok, det) = refused(&r, E_NOT_ALLOWED);
    c.check("12o a live staged intent can't be closed (finish it with execute)", ok, det);
    let r = c.send(&[ix_vault_execute(&p, &seller.pubkey(), &seller.pubkey(), &vbk, &mint, &seller.pubkey())], seller, &[]);
    let st = vault_owner_nonce(c, &vbk);
    c.check("12o ...and execute finishes it (lock extended, seal rotates)", r.is_ok() && st == Some((seller.pubkey(), 3)), format!("{st:?} {}", r.as_ref().err().map(|e| short(e)).unwrap_or_default()));

    // P3: a signed withdrawal whose recipient can't be paid must not freeze the vault.
    // Vault A (owner = rescue wallet, nonce 2, unlocked, holds 1.0M).
    let owner_a = vault_owner_nonce(c, &va).map(|x| x.0).unwrap_or_default();
    // (1) recipient = the vault's own address
    let act = VaultAction::Withdraw { amount: ONE, recipient: va.to_bytes(), next_seal: buyer_h.seal(&va, 3) };
    let sig = vault_sign(buyer_h, &p, &va, 2, act);
    let v0 = token_balance(c, &ata(&va, &mint));
    let r = c.send(&[ix_vault_stage(&p, &buyer.pubkey(), &va, 2, &act, &sig)], buyer, &[])
        .and_then(|_| c.send(&[ix_vault_execute(&p, &buyer.pubkey(), &buyer.pubkey(), &va, &mint, &va)], buyer, &[]));
    let v1 = token_balance(c, &ata(&va, &mint));
    let st = vault_owner_nonce(c, &va);
    c.check("12u withdraw to the vault's own address: refused, nothing moves, seal rotates", r.is_ok() && v1 == v0 && st == Some((owner_a, 3)), format!("{v0}->{v1} {st:?} {}", r.as_ref().err().map(|e| short(e)).unwrap_or_default()));
    // (2) recipient whose token account was handed to another key after the action was signed
    let x = Keypair::new();
    let act = VaultAction::Withdraw { amount: ONE, recipient: x.pubkey().to_bytes(), next_seal: buyer_h.seal(&va, 4) };
    let sig = vault_sign(buyer_h, &p, &va, 3, act);
    let r = c.send(&[ix_vault_stage(&p, &buyer.pubkey(), &va, 3, &act, &sig)], buyer, &[])
        .and_then(|_| c.send(&[ix_create_ata(&buyer.pubkey(), &x.pubkey(), &mint), ix_set_account_owner(&ata(&x.pubkey(), &mint), &x.pubkey(), &Keypair::new().pubkey())], buyer, &[&x]))
        .and_then(|_| c.send(&[ix_vault_execute(&p, &buyer.pubkey(), &buyer.pubkey(), &va, &mint, &x.pubkey())], buyer, &[]));
    let v2 = token_balance(c, &ata(&va, &mint));
    let st = vault_owner_nonce(c, &va);
    c.check("12v recipient's token account handed to another key: refused, nothing moves, seal rotates", r.is_ok() && v2 == v1 && st == Some((owner_a, 4)), format!("{v1}->{v2} {st:?} {}", r.as_ref().err().map(|e| short(e)).unwrap_or_default()));
    // (3) the executor passes the wrong token account: an error (the signed action survives), then the right one pays
    let act = VaultAction::Withdraw { amount: ONE, recipient: buyer.pubkey().to_bytes(), next_seal: buyer_h.seal(&va, 5) };
    let sig = vault_sign(buyer_h, &p, &va, 4, act);
    let mut bad = ix_vault_execute(&p, &buyer.pubkey(), &buyer.pubkey(), &va, &mint, &buyer.pubkey());
    bad.accounts[7] = w(ata(&seller.pubkey(), &mint));
    let r = c.send(&[ix_vault_stage(&p, &buyer.pubkey(), &va, 4, &act, &sig)], buyer, &[]).and_then(|_| c.send(&[bad], buyer, &[]));
    let (ok, det) = refused(&r, E_WRONG_RECIPIENT);
    c.check("12w executor passes the wrong token account: error, the signed action survives", ok && vault_owner_nonce(c, &va) == Some((owner_a, 4)), det);
    let b0 = token_balance(c, &ata(&buyer.pubkey(), &mint));
    let r = c.send(&[ix_vault_execute(&p, &buyer.pubkey(), &buyer.pubkey(), &va, &mint, &buyer.pubkey())], buyer, &[]);
    let b1 = token_balance(c, &ata(&buyer.pubkey(), &mint));
    c.check("12w ...then the right account is paid", r.is_ok() && b1 - b0 == ONE && vault_owner_nonce(c, &va) == Some((buyer.pubkey(), 5)), format!("+{} {}", b1.saturating_sub(b0), r.as_ref().err().map(|e| short(e)).unwrap_or_default()));

    // QUMINT rewards: not before sell-out, then an even share per NFT. Uses its own 2-NFT
    // collection, so it doesn't depend on the state of earlier sections.
    let _ = rc;
    let qcol = Keypair::new();
    let qc = qcol.pubkey();
    let qa = Keypair::new();
    let qb = Keypair::new();
    let r = c.send(&[ix_create_launch(&p, d, &seller.pubkey(), &qc, "quackers proof", "https://example.org/q.json", LAMPORTS_PER_SOL / 1000, 2, 500, 0)], seller, &[&qcol])
        .and_then(|_| c.send(&[ix_mint_sealed(&p, d, &seller.pubkey(), &qc, &qa.pubkey(), &seller.pubkey(), &seller_h.seal(&qa.pubkey(), 0))], seller, &[&qa]))
        .and_then(|_| c.send(&[ix_rewards_open(&p, d, &seller.pubkey(), &mint, &qc)], seller, &[]))
        .and_then(|_| c.send(&[ix_rewards_deposit(&p, &seller.pubkey(), &mint, &qc, 1_000 * ONE)], seller, &[]));
    let (ok, det) = refused(&r, E_NOT_SOLD_OUT);
    c.check("12p QUMINT rewards wait until the collection is sold out (1 of 2 minted)", ok, det);
    let r = c.send(&[ix_mint_sealed(&p, d, &buyer.pubkey(), &qc, &qb.pubkey(), &seller.pubkey(), &buyer_h.seal(&qb.pubkey(), 0))], buyer, &[&qb])
        .and_then(|_| c.send(&[ix_rewards_deposit(&p, &seller.pubkey(), &mint, &qc, 1_000 * ONE)], seller, &[]));
    c.check("12q sold-out collection: the bot deposits 1,000 QUMINT", r.is_ok(), r.as_ref().map(|s| ex(s)).unwrap_or_else(|e| short(e)));
    let r = c.send(&[ix_rewards_claim(&p, &seller.pubkey(), &mint, &qb.pubkey(), &qc, &seller.pubkey())], seller, &[]);
    c.check("12r only the NFT's owner can receive its QUMINT", r.is_err(), r.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));
    let b0 = token_balance(c, &ata(&buyer.pubkey(), &mint));
    let r = c.send(&[ix_rewards_claim(&p, &seller.pubkey(), &mint, &qb.pubkey(), &qc, &buyer.pubkey())], seller, &[]);
    let b1 = token_balance(c, &ata(&buyer.pubkey(), &mint));
    c.check("12s each NFT claims an even share (500 of 1,000); anyone can send it", r.is_ok() && b1 - b0 == 500 * ONE, format!("+{} {}", (b1 - b0) / ONE, r.as_ref().err().map(|e| short(e)).unwrap_or_default()));
    let r = c.send(&[ix_rewards_claim(&p, &buyer.pubkey(), &mint, &qb.pubkey(), &qc, &buyer.pubkey())], buyer, &[]);
    c.check("12t nothing to claim twice", r.is_err(), r.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));
}
