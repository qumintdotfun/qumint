//! qumint-hostile: attacks a deployed Qumint program on DEVNET and reports what got through.
//! EXPERIMENTAL, UNAUDITED. Refuses to run on mainnet.
//!
//! Run it after `qumint-prove` (the platform must already be set up), from the code folder:
//!   cargo run --release --manifest-path tools/qumint-prove/Cargo.toml --bin qumint-hostile
//!
//! It makes throwaway wallets (creator, Alice the seller, Bob the buyer, Mallory the attacker),
//! funds them from ~/.config/solana/id.json (about 0.25 devnet SOL, most of it swept back at the
//! end), and then tries to steal, redirect or replay at every step of mint, sealed transfer,
//! listing, buy and rewards.
//!
//! How to read the result. Every attack takes an instruction that is known to be good and
//! changes ONE thing. Right after a group of attacks, the unchanged instruction is sent as a
//! control and must work, which proves the attacks were refused for what was changed.
//!   [REFUSED]  the attack failed with the error we expect. Good.
//!   [REVIEW]   the attack failed, but with a different error. Usually fine; read the reason.
//!   [BREACH]   the attack WENT THROUGH. Stop and fix before launch.
//!   [OK]/[BROKEN]  a control (or an exact money check) worked / did not.
//! Results are printed and written to hostile-report.txt.

use std::collections::HashMap;
use std::fmt::Write as _;
use std::path::PathBuf;
use std::str::FromStr;

use sha2::{Digest, Sha256};
use solana_commitment_config::CommitmentConfig;
use solana_instruction::{AccountMeta, Instruction};
use solana_keypair::{read_keypair_file, Keypair};
use solana_pubkey::Pubkey;
use solana_rpc_client::rpc_client::RpcClient;
use solana_signer::Signer;
use solana_transaction::Transaction;
use wm_msg::{Action, SealMessage, SEAL_LEN};
use wm_seal::Seed;

const RPC: &str = "https://api.devnet.solana.com";
const MAINNET_GENESIS: &str = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const SOL: u64 = 1_000_000_000;
const MINT_PRICE: u64 = 2_000_000; // 0.002 SOL
const SALE_PRICE: u64 = 20_000_000; // 0.02 SOL
const HOLDER_SHARE_BPS: u16 = 5_000;

fn mpl_core_id() -> Pubkey {
    Pubkey::from_str("CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d").unwrap()
}
fn system_id() -> Pubkey {
    Pubkey::default()
}
fn loader_id() -> Pubkey {
    Pubkey::from_str("BPFLoaderUpgradeab1e11111111111111111111111").unwrap()
}

// ---------- expected errors ----------

/// The program's own errors (Anchor numbers them from 6000 in the order of `WmError`).
const SOLD_OUT: (&str, u32) = ("SoldOut", 6004);
const STALE_NONCE: (&str, u32) = ("StaleNonce", 6005);
const BAD_SIGNATURE: (&str, u32) = ("BadSignature", 6006);
const BAD_ACTION: (&str, u32) = ("BadAction", 6007);
const WRONG_RECIPIENT: (&str, u32) = ("WrongRecipient", 6008);
const NOT_LISTED: (&str, u32) = ("NotListed", 6010);
const PRICE_CHANGED: (&str, u32) = ("PriceChanged", 6011);
const NOT_ALLOWED: (&str, u32) = ("NotAllowed", 6012);
const NOTHING_TO_CLAIM: (&str, u32) = ("NothingToClaim", 6016);
/// Added Dec 10 (v8): the rewards pool only pays out once its collection has sold out.
const STILL_MINTING: (&str, u32) = ("StillMinting", 6022);
/// Anchor's own account checks: wrong address, wrong seeds, wrong owner, not the right kind of account.
const ACCOUNT_CHECK: &[(&str, u32)] = &[
    ("ConstraintHasOne", 2001), ("ConstraintRaw", 2003), ("ConstraintOwner", 2004), ("ConstraintSeeds", 2006),
    ("ConstraintAddress", 2012), ("AccountDiscriminatorMismatch", 3002), ("AccountDidNotDeserialize", 3003),
    ("AccountOwnedByWrongProgram", 3007), ("InvalidProgramId", 3008), ("AccountNotInitialized", 3012),
];

fn matches(e: &str, expect: &[(&str, u32)]) -> bool {
    expect.iter().any(|(name, n)| {
        e.contains(&format!("custom program error: 0x{n:x}")) || e.contains(&format!("Custom({n})")) || e.contains(&format!("Error Code: {name}"))
    })
}

// ---------- small helpers ----------

struct Ctx {
    rpc: RpcClient,
    report: String,
    refused: u32,
    review: u32,
    breach: u32,
    ok: u32,
    broken: u32,
}

impl Ctx {
    fn log(&mut self, s: impl AsRef<str>) {
        println!("{}", s.as_ref());
        let _ = writeln!(self.report, "{}", s.as_ref());
    }

    /// An attack: it must fail, ideally with one of the `expect` errors.
    fn attack(&mut self, name: &str, result: Result<String, String>, expect: &[(&str, u32)]) {
        match result {
            Ok(sig) => {
                self.breach += 1;
                self.log(format!("[BREACH]  {name}  IT WENT THROUGH: {sig}"));
            }
            Err(e) if matches(&e, expect) => {
                self.refused += 1;
                self.log(format!("[REFUSED] {name}"));
            }
            Err(e) => {
                self.review += 1;
                self.log(format!("[REVIEW]  {name}  refused, but not with the expected error: {}", short(&e)));
            }
        }
    }

    /// A control: the honest version must work (or a money check must be exact).
    fn control(&mut self, name: &str, good: bool, detail: impl AsRef<str>) {
        if good { self.ok += 1 } else { self.broken += 1 }
        self.log(format!("[{}]      {name}  {}", if good { "OK" } else { "BROKEN" }, detail.as_ref()));
    }
    fn control_tx(&mut self, name: &str, r: &Result<String, String>) {
        let detail = match r { Ok(_) => String::new(), Err(e) => short(e) };
        self.control(name, r.is_ok(), detail);
    }

    fn send(&self, ixs: &[Instruction], payer: &Keypair, signers: &[&Keypair]) -> Result<String, String> {
        let bh = self.rpc.get_latest_blockhash().map_err(|e| e.to_string())?;
        let mut all: Vec<&Keypair> = vec![payer];
        all.extend(signers.iter().copied().filter(|k| k.pubkey() != payer.pubkey()));
        let tx = Transaction::new_signed_with_payer(ixs, Some(&payer.pubkey()), &all, bh);
        self.rpc
            .send_and_confirm_transaction_with_spinner_and_commitment(&tx, CommitmentConfig::confirmed())
            .map(|s| s.to_string())
            .map_err(|e| format!("{e:?}"))
    }

    fn bal(&self, k: &Pubkey) -> u64 {
        self.rpc.get_balance(k).unwrap_or(0)
    }
    fn owner_of(&self, asset: &Pubkey) -> Option<Pubkey> {
        let data = self.rpc.get_account_data(asset).ok()?;
        Some(Pubkey::new_from_array(data.get(1..33)?.try_into().ok()?))
    }
    /// (nonce, listed)
    fn seal_state(&self, seal: &Pubkey) -> Option<(u64, bool)> {
        let d = self.rpc.get_account_data(seal).ok()?;
        let off = 8 + 32 + 32 + SEAL_LEN;
        Some((u64::from_le_bytes(d.get(off..off + 8)?.try_into().ok()?), *d.get(off + 8)? == 1))
    }
}

fn short(e: &str) -> String {
    let mut out = String::new();
    for key in ["custom program error", "Error Code", "Error Message", "InstructionError", "insufficient funds", "already in use"] {
        if let Some(i) = e.find(key) {
            let end = (i + 120).min(e.len());
            let _ = write!(out, "{} | ", e[i..end].replace('\n', " "));
        }
    }
    if out.is_empty() { e.chars().take(200).collect() } else { out }
}

fn disc(name: &str) -> [u8; 8] {
    let h = Sha256::digest(format!("global:{name}").as_bytes());
    h[..8].try_into().unwrap()
}
fn borsh_string(out: &mut Vec<u8>, s: &str) {
    out.extend_from_slice(&(s.len() as u32).to_le_bytes());
    out.extend_from_slice(s.as_bytes());
}
fn w(k: Pubkey) -> AccountMeta { AccountMeta::new(k, false) }
fn r(k: Pubkey) -> AccountMeta { AccountMeta::new_readonly(k, false) }
fn ws(k: Pubkey) -> AccountMeta { AccountMeta::new(k, true) }
fn rs(k: Pubkey) -> AccountMeta { AccountMeta::new_readonly(k, true) }
fn pda(program: &Pubkey, seeds: &[&[u8]]) -> Pubkey {
    Pubkey::find_program_address(seeds, program).0
}
fn transfer_sol(from: &Pubkey, to: &Pubkey, lamports: u64) -> Instruction {
    let mut data = 2u32.to_le_bytes().to_vec();
    data.extend_from_slice(&lamports.to_le_bytes());
    Instruction { program_id: system_id(), accounts: vec![ws(*from), w(*to)], data }
}
/// The attack: the same instruction with one account replaced.
fn swap(ix: &Instruction, index: usize, with: Pubkey) -> Instruction {
    let mut ix = ix.clone();
    ix.accounts[index].pubkey = with;
    ix
}

// ---------- the program's instructions (same account order as qumint-prove) ----------

/// The platform account and the wallets it pays.
struct Plat {
    program: Pubkey,
    platform: Pubkey,
    authority: Pubkey,
    buyback: Pubkey,  // the rewards pool / buyback address: gets the rest of the platform fee
    treasury: Pubkey, // gets treasury_share_bps of the platform fee
    fee_bps: u64,
    treasury_share_bps: u64,
    sale_fee_bps: u64,
    min_trade_fee_bps: u16,
}
impl Plat {
    fn launch(&self, collection: &Pubkey) -> Pubkey { pda(&self.program, &[b"launch", collection.as_ref()]) }
    fn seal(&self, asset: &Pubkey) -> Pubkey { pda(&self.program, &[b"seal", asset.as_ref()]) }
    fn intent(&self, asset: &Pubkey, payer: &Pubkey) -> Pubkey { pda(&self.program, &[b"intent", self.seal(asset).as_ref(), payer.as_ref()]) }
}

#[allow(clippy::too_many_arguments)]
fn ix_create_launch(p: &Plat, creator: &Pubkey, collection: &Pubkey, name: &str, price: u64, supply: u32, royalty_bps: u16, holder_share_bps: u16) -> Instruction {
    let mut data = disc("create_launch").to_vec();
    borsh_string(&mut data, name);
    borsh_string(&mut data, "https://example.org/test.json");
    data.extend_from_slice(&price.to_le_bytes());
    data.extend_from_slice(&supply.to_le_bytes());
    data.extend_from_slice(&royalty_bps.to_le_bytes());
    data.extend_from_slice(&holder_share_bps.to_le_bytes());
    Instruction {
        program_id: p.program,
        accounts: vec![ws(*creator), r(p.platform), ws(*collection), w(p.launch(collection)), r(p.authority), r(mpl_core_id()), r(system_id())],
        data,
    }
}

// mint_sealed account indexes
const M_PLATFORM: usize = 1;
const M_LAUNCH: usize = 2;
const M_COLLECTION: usize = 3;
const M_AUTHORITY: usize = 6;
const M_CREATOR: usize = 7;
const M_BUYBACK: usize = 8;
const M_TREASURY: usize = 9;
const M_CORE: usize = 11;
fn ix_mint(p: &Plat, minter: &Pubkey, collection: &Pubkey, asset: &Pubkey, creator: &Pubkey, seal_pub: &[u8; SEAL_LEN]) -> Instruction {
    let launch = p.launch(collection);
    let mut data = disc("mint_sealed").to_vec();
    data.extend_from_slice(seal_pub);
    Instruction {
        program_id: p.program,
        accounts: vec![
            ws(*minter), r(p.platform), w(launch), w(*collection), ws(*asset), w(p.seal(asset)),
            r(p.authority), w(*creator), w(p.buyback), w(p.treasury),
            w(pda(&p.program, &[b"wallet", launch.as_ref(), minter.as_ref()])), r(mpl_core_id()), r(system_id()),
        ],
        data,
    }
}

fn encode_action(out: &mut Vec<u8>, a: &Action) {
    match a {
        Action::Transfer { new_owner, next_seal } => {
            out.push(0);
            out.extend_from_slice(new_owner);
            out.extend_from_slice(next_seal);
        }
        Action::List { price_lamports, fallback_seal } => {
            out.push(1);
            out.extend_from_slice(&price_lamports.to_le_bytes());
            out.extend_from_slice(fallback_seal);
        }
    }
}
fn ix_stage(p: &Plat, payer: &Pubkey, asset: &Pubkey, nonce: u64, action: &Action, sig: &[u8]) -> Instruction {
    let mut data = disc("stage_intent").to_vec();
    data.extend_from_slice(&nonce.to_le_bytes());
    encode_action(&mut data, action);
    data.extend_from_slice(&(sig.len() as u32).to_le_bytes());
    data.extend_from_slice(sig);
    Instruction { program_id: p.program, accounts: vec![ws(*payer), r(p.seal(asset)), w(p.intent(asset, payer)), r(system_id())], data }
}

// execute_intent account indexes
const E_INTENT_PAYER: usize = 3;
const E_SEAL: usize = 4;
const E_ASSET: usize = 5;
const E_COLLECTION: usize = 6;
const E_NEW_OWNER: usize = 7;
const E_LAUNCH: usize = 8;
const E_OWNER: usize = 9;
#[allow(clippy::too_many_arguments)]
fn ix_execute(p: &Plat, executor: &Pubkey, intent_payer: &Pubkey, asset: &Pubkey, collection: &Pubkey, new_owner: &Pubkey, owner: &Pubkey) -> Instruction {
    Instruction {
        program_id: p.program,
        accounts: vec![
            ws(*executor), r(p.platform), w(p.intent(asset, intent_payer)), w(*intent_payer), w(p.seal(asset)), w(*asset), w(*collection),
            r(*new_owner), w(p.launch(collection)), w(*owner), r(p.authority), r(mpl_core_id()), r(system_id()),
        ],
        data: disc("execute_intent").to_vec(),
    }
}
fn ix_close_intent(p: &Plat, closer: &Pubkey, asset: &Pubkey, intent_payer: &Pubkey, refund_to: &Pubkey) -> Instruction {
    Instruction {
        program_id: p.program,
        accounts: vec![rs(*closer), w(p.intent(asset, intent_payer)), w(*refund_to), r(p.seal(asset))],
        data: disc("close_intent").to_vec(),
    }
}

// buy account indexes
const B_LAUNCH: usize = 2;
const B_SEAL: usize = 3;
const B_ASSET: usize = 4;
const B_COLLECTION: usize = 5;
const B_SELLER: usize = 6;
const B_CREATOR: usize = 7;
const B_BUYBACK: usize = 8;
const B_TREASURY: usize = 9;
const B_AUTHORITY: usize = 10;
#[allow(clippy::too_many_arguments)]
fn ix_buy(p: &Plat, buyer: &Pubkey, asset: &Pubkey, collection: &Pubkey, seller: &Pubkey, creator: &Pubkey, nonce: u64, max_price: u64, buyer_seal: &[u8; SEAL_LEN]) -> Instruction {
    let mut data = disc("buy").to_vec();
    data.extend_from_slice(&nonce.to_le_bytes());
    data.extend_from_slice(&max_price.to_le_bytes());
    data.extend_from_slice(buyer_seal);
    Instruction {
        program_id: p.program,
        accounts: vec![
            ws(*buyer), r(p.platform), w(p.launch(collection)), w(p.seal(asset)), w(*asset), w(*collection), w(*seller),
            w(*creator), w(p.buyback), w(p.treasury), r(p.authority), r(mpl_core_id()), r(system_id()),
        ],
        data,
    }
}

// claim_rewards account indexes
const C_LAUNCH: usize = 1;
const C_ASSET: usize = 3;
fn ix_claim(p: &Plat, payer: &Pubkey, asset: &Pubkey, collection: &Pubkey, owner: &Pubkey) -> Instruction {
    Instruction {
        program_id: p.program,
        accounts: vec![rs(*payer), w(p.launch(collection)), w(p.seal(asset)), r(*asset), w(*owner)],
        data: disc("claim_rewards").to_vec(),
    }
}

// ---------- seal holders (in memory; every NFT made here is a throwaway) ----------

struct Holder {
    seed: Seed,
    spent: HashMap<([u8; 32], u64), [u8; 32]>,
}
impl Holder {
    fn new() -> Holder {
        Holder { seed: Seed::generate().expect("no randomness"), spent: HashMap::new() }
    }
    fn seal(&self, asset: &Pubkey, nonce: u64) -> [u8; SEAL_LEN] {
        self.seed.seal_key(&asset.to_bytes(), nonce)
    }
    /// One seal, one message: the same rule the site keeps.
    fn sign(&mut self, program: &Pubkey, asset: &Pubkey, nonce: u64, action: Action) -> Vec<u8> {
        let msg = SealMessage { program_id: program.to_bytes(), asset: asset.to_bytes(), nonce, action };
        let digest = msg.digest();
        let prev = self.spent.insert((asset.to_bytes(), nonce), digest);
        assert!(prev.is_none() || prev == Some(digest), "this tool tried to sign two messages with one seal");
        self.seed.sign_unguarded(&msg).expect("signing failed").to_vec()
    }
}

// ---------- the run ----------

fn main() {
    let home = PathBuf::from(std::env::var("HOME").expect("HOME"));
    let wallet_path = std::env::var("QUMINT_WALLET").map(PathBuf::from).unwrap_or(home.join(".config/solana/id.json"));
    let rpc_url = std::env::var("QUMINT_RPC").unwrap_or(RPC.into());
    let funder = read_keypair_file(&wallet_path).expect("can't read the wallet (~/.config/solana/id.json or QUMINT_WALLET)");
    let program = match std::env::var("QUMINT_PROGRAM") {
        Ok(s) => Pubkey::from_str(s.trim()).expect("QUMINT_PROGRAM is not an address"),
        Err(_) => {
            let kp = std::env::var("QUMINT_PROGRAM_KEYPAIR").unwrap_or("target/deploy/wintermint-keypair.json".into());
            read_keypair_file(&kp).expect("can't read target/deploy/wintermint-keypair.json; run from the code folder or set QUMINT_PROGRAM").pubkey()
        }
    };

    let mut c = Ctx { rpc: RpcClient::new_with_commitment(rpc_url, CommitmentConfig::confirmed()), report: String::new(), refused: 0, review: 0, breach: 0, ok: 0, broken: 0 };
    match c.rpc.get_genesis_hash() {
        Ok(h) if h.to_string() == MAINNET_GENESIS => {
            eprintln!("This is MAINNET. qumint-hostile only runs on devnet or a local validator.");
            std::process::exit(2);
        }
        Ok(_) => {}
        Err(e) => {
            eprintln!("can't reach the RPC: {e}");
            std::process::exit(2);
        }
    }

    let platform = pda(&program, &[b"platform"]);
    let data = match c.rpc.get_account_data(&platform) {
        Ok(d) if d.len() >= 114 => d,
        _ => {
            eprintln!("The platform is not set up on this cluster yet. Run qumint-prove first.");
            std::process::exit(2);
        }
    };
    let u16_at = |o: usize| u16::from_le_bytes(data[o..o + 2].try_into().unwrap());
    let p = Plat {
        program,
        platform,
        authority: pda(&program, &[b"authority"]),
        buyback: Pubkey::new_from_array(data[40..72].try_into().unwrap()),
        treasury: Pubkey::new_from_array(data[76..108].try_into().unwrap()),
        fee_bps: u16_at(72) as u64,
        treasury_share_bps: u16_at(108) as u64,
        sale_fee_bps: u16_at(110) as u64,
        min_trade_fee_bps: u16_at(112),
    };
    let royalty_bps: u16 = p.min_trade_fee_bps.max(500);

    let (creator, alice, bob, mallory, poor) = (Keypair::new(), Keypair::new(), Keypair::new(), Keypair::new(), Keypair::new());
    let (mut alice_h, mut bob_h, mut mallory_h) = (Holder::new(), Holder::new(), Holder::new());
    let mal = mallory.pubkey();

    c.log("QUMINT HOSTILE RUN (devnet; experimental, unaudited)");
    c.log(format!("program  {program}"));
    c.log(format!("platform mint fee {} bps, resale fee {} bps, treasury share {} bps, min royalty {} bps", p.fee_bps, p.sale_fee_bps, p.treasury_share_bps, p.min_trade_fee_bps));
    c.log(format!("creator {}  alice {}  bob {}  mallory {}", creator.pubkey(), alice.pubkey(), bob.pubkey(), mal));
    if c.bal(&funder.pubkey()) < SOL * 4 / 10 {
        c.log("Need at least 0.4 devnet SOL in the wallet. Get some at https://faucet.solana.com");
        std::process::exit(2);
    }

    // ---- setup: fund the throwaway wallets, two collections ----
    let fund = [
        transfer_sol(&funder.pubkey(), &creator.pubkey(), SOL * 3 / 100),
        transfer_sol(&funder.pubkey(), &alice.pubkey(), SOL * 6 / 100),
        transfer_sol(&funder.pubkey(), &bob.pubkey(), SOL * 8 / 100),
        transfer_sol(&funder.pubkey(), &mal, SOL * 4 / 100),
        transfer_sol(&funder.pubkey(), &poor.pubkey(), SOL * 12 / 1000),
    ];
    let mut topups = fund.to_vec();
    for k in [p.buyback, p.treasury] {
        if c.bal(&k) == 0 { topups.push(transfer_sol(&funder.pubkey(), &k, SOL / 1000)); }
    }
    if let Err(e) = c.send(&topups, &funder, &[]) { c.log(format!("setup: funding failed: {}", short(&e))); finish(c) }

    let (col1_kp, col2_kp) = (Keypair::new(), Keypair::new());
    let (col1, col2) = (col1_kp.pubkey(), col2_kp.pubkey());
    let r1 = c.send(&[ix_create_launch(&p, &creator.pubkey(), &col1, "hostile one", MINT_PRICE, 3, royalty_bps, HOLDER_SHARE_BPS)], &creator, &[&col1_kp]);
    let r2 = c.send(&[ix_create_launch(&p, &creator.pubkey(), &col2, "hostile two", MINT_PRICE, 2, royalty_bps, 0)], &creator, &[&col2_kp]);
    if let Err(e) = r1.and(r2) { c.log(format!("setup: create_launch failed: {}", short(&e))); finish(c) }
    let (launch1, launch2) = (p.launch(&col1), p.launch(&col2));

    // =====================================================================
    c.log("\n-- 1. mint: can the money or the NFT be redirected? --");
    let a_kp = Keypair::new();
    let a = a_kp.pubkey();
    let good = ix_mint(&p, &alice.pubkey(), &col1, &a, &creator.pubkey(), &alice_h.seal(&a, 0));
    for (name, ix, expect) in [
        ("1a mint price paid to the attacker instead of the creator", swap(&good, M_CREATOR, mal), ACCOUNT_CHECK),
        ("1b platform fee paid to the attacker instead of the rewards/buyback wallet", swap(&good, M_BUYBACK, mal), ACCOUNT_CHECK),
        ("1c platform fee paid to the attacker instead of the treasury", swap(&good, M_TREASURY, mal), ACCOUNT_CHECK),
        ("1d mint counted against another collection's launch", swap(&good, M_LAUNCH, launch2), ACCOUNT_CHECK),
        ("1e mint into another collection than the launch's", swap(&good, M_COLLECTION, col2), ACCOUNT_CHECK),
        ("1f a fake platform account", swap(&good, M_PLATFORM, launch1), ACCOUNT_CHECK),
        ("1g a fake authority (so the attacker would hold the freeze)", swap(&good, M_AUTHORITY, mal), ACCOUNT_CHECK),
        ("1h a fake Metaplex Core program", swap(&good, M_CORE, system_id()), ACCOUNT_CHECK),
    ] {
        let res = c.send(&[ix], &alice, &[&a_kp]);
        c.attack(name, res, expect);
    }
    let res = c.send(&[good], &alice, &[&a_kp]);
    c.control_tx("1  control: the honest mint works (NFT A, Alice)", &res);

    let (b_kp, d_kp, x_kp) = (Keypair::new(), Keypair::new(), Keypair::new());
    let (b, d, x) = (b_kp.pubkey(), d_kp.pubkey(), x_kp.pubkey());
    let rb = c.send(&[ix_mint(&p, &bob.pubkey(), &col1, &b, &creator.pubkey(), &bob_h.seal(&b, 0))], &bob, &[&b_kp]);
    let rd = c.send(&[ix_mint(&p, &alice.pubkey(), &col1, &d, &creator.pubkey(), &alice_h.seal(&d, 0))], &alice, &[&d_kp]);
    let rx = c.send(&[ix_mint(&p, &alice.pubkey(), &col2, &x, &creator.pubkey(), &alice_h.seal(&x, 0))], &alice, &[&x_kp]);
    c.control_tx("1  control: NFT B (Bob), NFT D (Alice) and NFT X in the other collection minted", &rb.and(rd).and(rx));
    let extra = Keypair::new();
    let res = c.send(&[ix_mint(&p, &mal, &col1, &extra.pubkey(), &creator.pubkey(), &mallory_h.seal(&extra.pubkey(), 0))], &mallory, &[&extra]);
    c.attack("1i a fourth mint from a collection of three", res, &[SOLD_OUT]);

    // =====================================================================
    c.log("\n-- 2. seals: can anyone but the seal holder move NFT A? --");
    let to_bob = Action::Transfer { new_owner: bob.pubkey().to_bytes(), next_seal: bob_h.seal(&a, 1) };
    let sig = alice_h.sign(&program, &a, 0, to_bob);
    let to_mal = Action::Transfer { new_owner: mal.to_bytes(), next_seal: mallory_h.seal(&a, 1) };
    let mal_sig = mallory_h.sign(&program, &a, 0, to_mal);
    for (name, ix, expect) in [
        ("2a the attacker signs with her own seed", ix_stage(&p, &mal, &a, 0, &to_mal, &mal_sig), &[BAD_SIGNATURE][..]),
        ("2b Alice's real signature, recipient changed to the attacker", ix_stage(&p, &mal, &a, 0, &Action::Transfer { new_owner: mal.to_bytes(), next_seal: bob_h.seal(&a, 1) }, &sig), &[BAD_SIGNATURE]),
        ("2c Alice's real signature, next seal changed to the attacker's", ix_stage(&p, &mal, &a, 0, &Action::Transfer { new_owner: bob.pubkey().to_bytes(), next_seal: mallory_h.seal(&a, 1) }, &sig), &[BAD_SIGNATURE]),
        ("2d Alice's real signature turned into a 1-lamport listing", ix_stage(&p, &mal, &a, 0, &Action::List { price_lamports: 1, fallback_seal: bob_h.seal(&a, 1) }, &sig), &[BAD_SIGNATURE]),
        ("2e Alice's signature for NFT A replayed on her other NFT D", ix_stage(&p, &mal, &d, 0, &to_bob, &sig), &[BAD_SIGNATURE]),
        ("2f Alice's signature with the wrong nonce", ix_stage(&p, &mal, &a, 1, &to_bob, &sig), &[STALE_NONCE]),
        ("2g a signature cut short by one byte", ix_stage(&p, &mal, &a, 0, &to_bob, &sig[..848]), &[BAD_SIGNATURE]),
        ("2h an all-zero signature", ix_stage(&p, &mal, &a, 0, &to_bob, &[0u8; 849]), &[BAD_SIGNATURE]),
    ] {
        let res = c.send(&[ix], &mallory, &[]);
        c.attack(name, res, expect);
    }
    let res = c.send(&[ix_stage(&p, &alice.pubkey(), &a, 0, &to_bob, &sig)], &alice, &[]);
    c.control_tx("2  control: Alice posts her signed transfer of A to Bob", &res);
    let res = c.send(&[ix_stage(&p, &mal, &a, 0, &to_bob, &sig)], &mallory, &[]);
    c.control_tx("2  control: anyone may relay a valid signature (Mallory posts a copy; it can still only do what Alice signed)", &res);

    c.log("\n-- 3. executing the approved transfer: can it be bent? --");
    let good = ix_execute(&p, &mal, &alice.pubkey(), &a, &col1, &bob.pubkey(), &alice.pubkey());
    for (name, ix, expect) in [
        ("3a deliver the NFT to the attacker instead of Bob", swap(&good, E_NEW_OWNER, mal), &[WRONG_RECIPIENT][..]),
        ("3b pay the leaving owner's rewards to the attacker", swap(&good, E_OWNER, mal), &[WRONG_RECIPIENT]),
        ("3c send the intent's rent refund to the attacker", swap(&good, E_INTENT_PAYER, mal), ACCOUNT_CHECK),
        ("3d use A's approval to move NFT D", swap(&good, E_ASSET, d), ACCOUNT_CHECK),
        ("3e use A's approval with D's seal account", swap(&good, E_SEAL, p.seal(&d)), ACCOUNT_CHECK),
        ("3f pass another collection", swap(&good, E_COLLECTION, col2), ACCOUNT_CHECK),
        ("3g pass another collection's reward vault", swap(&good, E_LAUNCH, launch2), ACCOUNT_CHECK),
    ] {
        let res = c.send(&[ix], &mallory, &[]);
        c.attack(name, res, expect);
    }
    let res = c.send(&[ix_close_intent(&p, &mal, &a, &alice.pubkey(), &alice.pubkey())], &mallory, &[]);
    c.attack("3h a stranger cancels Alice's pending transfer", res, &[NOT_ALLOWED]);
    let res = c.send(&[ix_close_intent(&p, &alice.pubkey(), &a, &alice.pubkey(), &alice.pubkey())], &alice, &[]);
    c.attack("3h2 Alice closes her own live intent (would let a client sign the same seal twice)", res, &[NOT_ALLOWED]);
    let res = c.send(&[ix_close_intent(&p, &mal, &a, &alice.pubkey(), &mal)], &mallory, &[]);
    c.attack("3i a stranger closes Alice's intent and takes its rent", res, ACCOUNT_CHECK);

    let res = c.send(&[good.clone()], &mallory, &[]);
    c.control_tx("3  control: anyone can execute it exactly as signed (Mallory pays the fee)", &res);
    let (own, st) = (c.owner_of(&a), c.seal_state(&p.seal(&a)));
    c.control("3  control: Bob owns A, seal moved to nonce 1", own == Some(bob.pubkey()) && st == Some((1, false)), format!("owner={own:?} seal={st:?}"));

    let res = c.send(&[good], &mallory, &[]);
    c.attack("3j execute the same approval twice", res, ACCOUNT_CHECK);
    let res = c.send(&[ix_execute(&p, &mal, &mal, &a, &col1, &bob.pubkey(), &bob.pubkey())], &mallory, &[]);
    c.attack("3k execute Mallory's leftover copy of the spent signature", res, &[STALE_NONCE]);
    let res = c.send(&[ix_stage(&p, &alice.pubkey(), &a, 0, &to_bob, &sig)], &alice, &[]);
    c.attack("3l post the spent signature again", res, &[STALE_NONCE]);
    let back = Action::Transfer { new_owner: alice.pubkey().to_bytes(), next_seal: alice_h.seal(&a, 2) };
    let back_sig = alice_h.sign(&program, &a, 1, back);
    let res = c.send(&[ix_stage(&p, &alice.pubkey(), &a, 1, &back, &back_sig)], &alice, &[]);
    c.attack("3m the previous owner signs A back to herself with her own next seal", res, &[BAD_SIGNATURE]);
    let m0 = c.bal(&mal);
    let res = c.send(&[ix_close_intent(&p, &bob.pubkey(), &a, &mal, &mal)], &bob, &[]);
    let m1 = c.bal(&mal);
    c.control("3  control: a stale intent can be cleaned up by anyone, and its rent goes back to whoever posted it", res.is_ok() && m1 > m0, format!("poster +{} lamports {}", m1 as i128 - m0 as i128, res.err().map(|e| short(&e)).unwrap_or_default()));

    // =====================================================================
    c.log("\n-- 4. buying listed NFT D: can the money be redirected or the price dodged? --");
    let list = Action::List { price_lamports: SALE_PRICE, fallback_seal: alice_h.seal(&d, 1) };
    let list_sig = alice_h.sign(&program, &d, 0, list);
    let res = c.send(&[ix_stage(&p, &alice.pubkey(), &d, 0, &list, &list_sig)], &alice, &[])
        .and_then(|_| c.send(&[ix_execute(&p, &alice.pubkey(), &alice.pubkey(), &d, &col1, &d, &alice.pubkey())], &alice, &[]));
    c.control_tx("4  control: Alice lists D for 0.02 SOL", &res);
    let st = c.seal_state(&p.seal(&d));
    c.control("4  control: D is listed at nonce 1", st == Some((1, true)), format!("{st:?}"));

    let bob_seal = bob_h.seal(&d, 2);
    let good = ix_buy(&p, &bob.pubkey(), &d, &col1, &alice.pubkey(), &creator.pubkey(), 1, SALE_PRICE, &bob_seal);
    for (name, ix, expect) in [
        ("4a sale proceeds paid to the attacker instead of the seller", swap(&good, B_SELLER, mal), ACCOUNT_CHECK),
        ("4b royalty paid to the attacker instead of the creator", swap(&good, B_CREATOR, mal), ACCOUNT_CHECK),
        ("4c platform fee paid to the attacker instead of the rewards/buyback wallet", swap(&good, B_BUYBACK, mal), ACCOUNT_CHECK),
        ("4d platform fee paid to the attacker instead of the treasury", swap(&good, B_TREASURY, mal), ACCOUNT_CHECK),
        ("4e another collection's launch (to dodge this one's royalty and holder share)", swap(&good, B_LAUNCH, launch2), ACCOUNT_CHECK),
        ("4f D's listing with another NFT's seal account", swap(&good, B_SEAL, p.seal(&a)), ACCOUNT_CHECK),
        ("4g pay for D, take NFT A", swap(&good, B_ASSET, a), ACCOUNT_CHECK),
        ("4h pass another collection", swap(&good, B_COLLECTION, col2), ACCOUNT_CHECK),
        ("4i a fake authority", swap(&good, B_AUTHORITY, mal), ACCOUNT_CHECK),
        ("4j buyer caps the price 1 lamport under the listing", ix_buy(&p, &bob.pubkey(), &d, &col1, &alice.pubkey(), &creator.pubkey(), 1, SALE_PRICE - 1, &bob_seal), &[PRICE_CHANGED]),
        ("4k buy against an older nonce", ix_buy(&p, &bob.pubkey(), &d, &col1, &alice.pubkey(), &creator.pubkey(), 0, SALE_PRICE, &bob_seal), &[STALE_NONCE]),
        ("4l buy against a future nonce", ix_buy(&p, &bob.pubkey(), &d, &col1, &alice.pubkey(), &creator.pubkey(), 2, SALE_PRICE, &bob_seal), &[STALE_NONCE]),
        ("4m buyer reinstalls the seller's own fallback seal (seller could take it back)", ix_buy(&p, &bob.pubkey(), &d, &col1, &alice.pubkey(), &creator.pubkey(), 1, SALE_PRICE, &alice_h.seal(&d, 1)), &[BAD_ACTION]),
    ] {
        let res = c.send(&[ix], &bob, &[]);
        c.attack(name, res, expect);
    }
    let res = c.send(&[ix_buy(&p, &alice.pubkey(), &d, &col1, &alice.pubkey(), &creator.pubkey(), 1, SALE_PRICE, &alice_h.seal(&d, 2))], &alice, &[]);
    c.attack("4n the seller buys her own listing (wash sale to farm holder rewards)", res, &[WRONG_RECIPIENT]);
    let res = c.send(&[ix_buy(&p, &mal, &b, &col1, &system_id(), &creator.pubkey(), 0, u64::MAX, &mallory_h.seal(&b, 1))], &mallory, &[]);
    c.attack("4o buy Bob's NFT B, which is not for sale", res, &[NOT_LISTED, ("ConstraintMut", 2000), ACCOUNT_CHECK[4]]);

    // The honest buy, with every party a different wallet, checked to the lamport.
    let platform_cut = SALE_PRICE * p.sale_fee_bps / 10_000;
    let royalty = SALE_PRICE * royalty_bps as u64 / 10_000;
    let holders = royalty * HOLDER_SHARE_BPS as u64 / 10_000;
    let to_treasury = platform_cut * p.treasury_share_bps / 10_000;
    let share = holders / 3; // three NFTs minted; D's own share goes to the seller at the sale
    let mut want: HashMap<Pubkey, i128> = HashMap::new();
    *want.entry(p.buyback).or_default() += (platform_cut - to_treasury) as i128;
    *want.entry(p.treasury).or_default() += to_treasury as i128;
    *want.entry(creator.pubkey()).or_default() += (royalty - holders) as i128;
    *want.entry(alice.pubkey()).or_default() += (SALE_PRICE - platform_cut - royalty + share) as i128;
    *want.entry(launch1).or_default() += (holders - share) as i128;
    let before: HashMap<Pubkey, u64> = want.keys().map(|k| (*k, c.bal(k))).collect();
    let (bob0, vault0) = (c.bal(&bob.pubkey()), c.bal(&launch1));
    let res = c.send(&[good.clone()], &bob, &[]);
    c.control_tx("4  control: Bob's honest buy works", &res);
    let mut exact = true;
    let mut detail = String::new();
    for (k, w_) in &want {
        let got = c.bal(k) as i128 - before[k] as i128;
        if got != *w_ { exact = false; let _ = write!(detail, "{k}: got {got}, expected {w_}; "); }
    }
    c.control("4  money: platform fee, royalty, holder share and seller proceeds each landed to the lamport", exact, detail);
    let paid = bob0 as i128 - c.bal(&bob.pubkey()) as i128;
    c.control("4  money: the buyer paid the price plus only the network fee", paid >= SALE_PRICE as i128 && paid <= SALE_PRICE as i128 + 100_000, format!("paid {paid} for a {SALE_PRICE} listing"));
    let (own, st) = (c.owner_of(&d), c.seal_state(&p.seal(&d)));
    c.control("4  control: Bob owns D, nonce 2, no longer listed", own == Some(bob.pubkey()) && st == Some((2, false)), format!("owner={own:?} seal={st:?}"));

    let res = c.send(&[good], &bob, &[]);
    c.attack("4p the same buy sent twice", res, &[NOT_LISTED, STALE_NONCE, ACCOUNT_CHECK[4]]);
    let claw = Action::Transfer { new_owner: alice.pubkey().to_bytes(), next_seal: alice_h.seal(&d, 3) };
    let claw_sig = alice_h.sign(&program, &d, 2, claw);
    let res = c.send(&[ix_stage(&p, &alice.pubkey(), &d, 2, &claw, &claw_sig)], &alice, &[]);
    c.attack("4q after being paid, the seller signs D back to herself", res, &[BAD_SIGNATURE]);

    // Relist and cancel: a buyer holding the old listing must not be able to use it.
    let relist = Action::List { price_lamports: SALE_PRICE, fallback_seal: bob_h.seal(&d, 3) };
    let relist_sig = bob_h.sign(&program, &d, 2, relist);
    let cancel = Action::Transfer { new_owner: bob.pubkey().to_bytes(), next_seal: bob_h.seal(&d, 4) };
    let cancel_sig = bob_h.sign(&program, &d, 3, cancel);
    let res = c.send(&[ix_stage(&p, &bob.pubkey(), &d, 2, &relist, &relist_sig)], &bob, &[])
        .and_then(|_| c.send(&[ix_execute(&p, &bob.pubkey(), &bob.pubkey(), &d, &col1, &d, &bob.pubkey())], &bob, &[]))
        .and_then(|_| c.send(&[ix_stage(&p, &bob.pubkey(), &d, 3, &cancel, &cancel_sig)], &bob, &[]))
        .and_then(|_| c.send(&[ix_execute(&p, &bob.pubkey(), &bob.pubkey(), &d, &col1, &bob.pubkey(), &bob.pubkey())], &bob, &[]));
    c.control_tx("4  control: Bob relists D, then cancels with his fallback seal", &res);
    let res = c.send(&[ix_buy(&p, &mal, &d, &col1, &bob.pubkey(), &creator.pubkey(), 3, SALE_PRICE, &mallory_h.seal(&d, 4))], &mallory, &[]);
    c.attack("4r buy a listing that was just cancelled", res, &[NOT_LISTED, STALE_NONCE, ACCOUNT_CHECK[4]]);

    // =====================================================================
    c.log("\n-- 5. holder rewards: can anyone take more than their NFT's share? --");
    let good = ix_claim(&p, &mal, &b, &col1, &bob.pubkey());
    let res = c.send(&[ix_claim(&p, &mal, &b, &col1, &mal)], &mallory, &[]);
    c.attack("5a claim B's rewards into the attacker's wallet", res, &[WRONG_RECIPIENT]);
    let res = c.send(&[swap(&good, C_LAUNCH, launch2)], &mallory, &[]);
    c.attack("5b claim from another collection's vault", res, ACCOUNT_CHECK);
    let res = c.send(&[swap(&good, C_ASSET, a)], &mallory, &[]);
    c.attack("5c B's reward record with NFT A's account", res, ACCOUNT_CHECK);
    let res = c.send(&[swap(&ix_claim(&p, &alice.pubkey(), &x, &col2, &alice.pubkey()), C_LAUNCH, launch1)], &alice, &[]);
    c.attack("5d an NFT from another collection draws on this collection's rewards", res, ACCOUNT_CHECK);
    let bob1 = c.bal(&bob.pubkey());
    let res = c.send(&[good.clone()], &mallory, &[]);
    let got = c.bal(&bob.pubkey()) as i128 - bob1 as i128;
    c.control("5  control: anyone can press claim for B; its owner receives exactly one third of the holder share", res.is_ok() && got == share as i128, format!("owner +{got} (share {share}) {}", res.err().map(|e| short(&e)).unwrap_or_default()));
    let res = c.send(&[good], &mallory, &[]);
    c.attack("5e claim the same rewards twice", res, &[NOTHING_TO_CLAIM]);
    let res = c.send(&[ix_claim(&p, &bob.pubkey(), &d, &col1, &bob.pubkey())], &bob, &[]);
    c.attack("5f the buyer of D claims rewards from before he owned it", res, &[NOTHING_TO_CLAIM]);
    let res = c.send(&[ix_claim(&p, &mal, &a, &col1, &bob.pubkey())], &mallory, &[]);
    c.control_tx("5  control: A's share is claimed too", &res);
    let left = c.bal(&launch1) as i128 - vault0 as i128;
    let dust = holders as i128 - 3 * share as i128;
    c.control("5  money: after every NFT has claimed, the vault holds only rounding dust; nothing was overdrawn", left == dust, format!("vault holds {left} more than before the sale (dust should be {dust})"));

    // =====================================================================
    c.log("\n-- 6. admin --");
    let mut data = disc("init_platform").to_vec();
    for v in [0u16, 10_000, 0, 0] { data.extend_from_slice(&v.to_le_bytes()); }
    data.extend_from_slice(mal.as_ref());
    let program_data = pda(&loader_id(), &[program.as_ref()]);
    let ix = Instruction { program_id: program, accounts: vec![ws(mal), w(p.platform), r(p.authority), r(mal), r(mal), r(program), r(program_data), r(system_id())], data };
    let res = c.send(&[ix], &mallory, &[]);
    match &res {
        Err(e) if e.contains("already in use") => { c.refused += 1; c.log("[REFUSED] 6a set the platform up a second time with the attacker as admin"); }
        _ => c.attack("6a set the platform up a second time with the attacker as admin", res, &[NOT_ALLOWED]),
    }
    let mut data = disc("update_platform").to_vec();
    for v in [0u16, 10_000, 0, 0] { data.extend_from_slice(&v.to_le_bytes()); }
    data.extend_from_slice(mal.as_ref());
    let ix = Instruction { program_id: program, accounts: vec![rs(mal), w(p.platform), r(mal), r(mal)], data };
    let res = c.send(&[ix], &mallory, &[]);
    c.attack("6b a stranger makes herself admin and points all fees at herself", res, &[NOT_ALLOWED]);
    let pool = pda(&program, &[b"pool"]);
    let ix = Instruction { program_id: program, accounts: vec![ws(mal), r(p.platform), w(pool), r(launch1), r(system_id())], data: disc("set_rewards_pool").to_vec() };
    let res = c.send(&[ix], &mallory, &[]);
    c.attack("6c a stranger points the rewards pool at her own collection", res, &[NOT_ALLOWED]);
    let ix = Instruction { program_id: program, accounts: vec![w(pool), w(launch1)], data: disc("distribute_pool").to_vec() };
    let res = c.send(&[ix], &mallory, &[]);
    c.attack("6d pay the rewards pool out to a collection it is not pointed at", res, &[BAD_ACTION, STILL_MINTING, ACCOUNT_CHECK[5], ACCOUNT_CHECK[6], ACCOUNT_CHECK[7], ACCOUNT_CHECK[9]]);

    // =====================================================================
    c.log("\n-- 7. known limit: a creator whose wallet is empty --");
    let col3_kp = Keypair::new();
    let col3 = col3_kp.pubkey();
    let tiny = 100_000u64; // 0.0001 SOL: the creator's cut is under Solana's rent minimum
    let res = c.send(&[ix_create_launch(&p, &poor.pubkey(), &col3, "hostile three", tiny, 2, royalty_bps, 0)], &poor, &[&col3_kp])
        .and_then(|_| { let left = c.bal(&poor.pubkey()); c.send(&[transfer_sol(&poor.pubkey(), &funder.pubkey(), left.saturating_sub(5_000))], &poor, &[]) });
    let emptied = res.is_ok() && c.bal(&poor.pubkey()) == 0;
    if emptied {
        let n1 = Keypair::new();
        let res = c.send(&[ix_mint(&p, &bob.pubkey(), &col3, &n1.pubkey(), &poor.pubkey(), &bob_h.seal(&n1.pubkey(), 0))], &bob, &[&n1]);
        c.log(format!("[INFO]    7a creator has 0 SOL, mint price 0.0001 SOL: the mint {}", match &res { Ok(_) => "WORKED".to_string(), Err(e) => format!("FAILED for the buyer ({})", short(e)) }));
        let _ = c.send(&[transfer_sol(&funder.pubkey(), &poor.pubkey(), SOL / 1000)], &funder, &[]);
        let n2 = Keypair::new();
        let res = c.send(&[ix_mint(&p, &bob.pubkey(), &col3, &n2.pubkey(), &poor.pubkey(), &bob_h.seal(&n2.pubkey(), 0))], &bob, &[&n2]);
        c.log(format!("[INFO]    7b same mint after sending the creator 0.001 SOL: {}", match &res { Ok(_) => "worked".to_string(), Err(e) => format!("failed ({})", short(e)) }));
    } else {
        c.log(format!("[INFO]    7  skipped: could not empty the creator's wallet ({})", res.err().map(|e| short(&e)).unwrap_or_default()));
    }

    // ---- give the devnet SOL back ----
    for k in [&creator, &alice, &bob, &mallory, &poor] {
        let left = c.bal(&k.pubkey());
        if left > 10_000 { let _ = c.send(&[transfer_sol(&k.pubkey(), &funder.pubkey(), left - 5_000)], k, &[]); }
    }
    finish(c)
}

fn finish(mut c: Ctx) -> ! {
    let summary = format!(
        "\nRESULT: {} attacks refused as expected, {} refused for another reason (review), {} WENT THROUGH; controls: {} ok, {} broken",
        c.refused, c.review, c.breach, c.ok, c.broken
    );
    c.log(&summary);
    if c.breach > 0 { c.log("At least one attack went through. Do not launch until it is understood."); }
    if c.broken > 0 { c.log("A control failed: either the program changed (accounts or fees) or this tool is out of date. The attacks after it are not reliable."); }
    let _ = std::fs::write("hostile-report.txt", &c.report);
    println!("Report saved to hostile-report.txt");
    std::process::exit(if c.breach == 0 && c.broken == 0 && c.refused > 0 { 0 } else { 1 })
}
