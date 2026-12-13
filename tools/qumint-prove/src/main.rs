//! qumint-prove: runs the devnet must-prove checks against a deployed Qumint program.
//! EXPERIMENTAL, UNAUDITED, DEVNET ONLY.
//!
//! Usage (from the code folder, after `anchor deploy`):
//!   cargo run --release --manifest-path tools/qumint-prove/Cargo.toml
//!
//! It uses ~/.config/solana/id.json as the creator/seller wallet, makes a throwaway
//! buyer wallet, mints one sealed NFT and walks it through every check:
//!   1. owner's direct Core transfer + burn FAIL; execute_intent moves it
//!   2. owner can't lift the freeze or add a plugin that gets around it
//!   3. stage_intent with the 849-byte signature runs (no stack overflow)
//!   4. transfer-to-self works and the owner is read from bytes 1..33
//!   5. buy works when creator == seller == treasury (duplicate payees)
//! Results are printed and written to prove-report.txt.

use std::fmt::Write as _;
use std::path::PathBuf;
use std::str::FromStr;

use mpl_core::types::{BurnDelegate, PermanentFreezeDelegate, Plugin, PluginType, TransferDelegate};
use sha2::{Digest, Sha256};
use solana_commitment_config::CommitmentConfig;
use solana_instruction::{AccountMeta, Instruction};
use solana_keypair::{read_keypair_file, Keypair};
use solana_pubkey::Pubkey;
use solana_rpc_client::rpc_client::RpcClient;
use solana_signer::Signer;
use solana_transaction::Transaction;
use wm_msg::{Action, SealMessage, SEAL_LEN};
use wm_seal::{Seed, SpendGuard};

mod token_checks;

const RPC: &str = "https://api.devnet.solana.com";
const LAMPORTS_PER_SOL: u64 = 1_000_000_000;

fn mpl_core_id() -> Pubkey {
    Pubkey::from_str("CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d").unwrap()
}
fn system_id() -> Pubkey {
    Pubkey::default() // 11111111111111111111111111111111
}

// ---------- small helpers ----------

struct Ctx {
    rpc: RpcClient,
    report: String,
    passed: u32,
    failed: u32,
}

impl Ctx {
    fn log(&mut self, s: impl AsRef<str>) {
        println!("{}", s.as_ref());
        let _ = writeln!(self.report, "{}", s.as_ref());
    }
    fn check(&mut self, name: &str, ok: bool, detail: impl AsRef<str>) {
        let tag = if ok { "PASS" } else { "FAIL" };
        if ok { self.passed += 1 } else { self.failed += 1 }
        self.log(format!("[{tag}] {name}  {}", detail.as_ref()));
    }

    /// Send a transaction; returns Ok(signature) or Err(error text incl. logs).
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

    fn tx_size(&self, ixs: &[Instruction], payer: &Keypair, signers: &[&Keypair]) -> usize {
        let bh = self.rpc.get_latest_blockhash().unwrap_or_default();
        let mut all: Vec<&Keypair> = vec![payer];
        all.extend(signers.iter().copied().filter(|k| k.pubkey() != payer.pubkey()));
        let tx = Transaction::new_signed_with_payer(ixs, Some(&payer.pubkey()), &all, bh);
        bincode::serialize(&tx).map(|b| b.len()).unwrap_or(0)
    }

    fn owner_of(&self, asset: &Pubkey) -> Option<Pubkey> {
        let data = self.rpc.get_account_data(asset).ok()?;
        let bytes: [u8; 32] = data.get(1..33)?.try_into().ok()?;
        Some(Pubkey::new_from_array(bytes))
    }

    /// Core asset/collection: (name, uri). Asset layout: key, owner, update authority, name, uri.
    fn name_uri(&self, acct: &Pubkey, is_collection: bool) -> Option<(String, String)> {
        let d = self.rpc.get_account_data(acct).ok()?;
        let mut i = 1 + 32;
        if !is_collection {
            let kind = *d.get(i)?;
            i += 1;
            if kind != 0 { i += 32; }
        }
        let rd = |i: &mut usize| -> Option<String> {
            let n = u32::from_le_bytes(d.get(*i..*i + 4)?.try_into().ok()?) as usize;
            let s = String::from_utf8(d.get(*i + 4..*i + 4 + n)?.to_vec()).ok()?;
            *i += 4 + n;
            Some(s)
        };
        let name = rd(&mut i)?;
        let uri = rd(&mut i)?;
        Some((name, uri))
    }

    fn seal_state(&self, seal: &Pubkey) -> Option<(u64, bool)> {
        let d = self.rpc.get_account_data(seal).ok()?;
        let off = 8 + 32 + 32 + SEAL_LEN;
        let nonce = u64::from_le_bytes(d.get(off..off + 8)?.try_into().ok()?);
        let listed = *d.get(off + 8)? == 1;
        Some((nonce, listed))
    }
}

fn short(e: &str) -> String {
    // Keep the interesting part of an RPC error: custom error codes and program log lines.
    let mut out = String::new();
    for key in ["custom program error", "Error Code", "Error Message", "InstructionError", "Program log: Error"] {
        if let Some(i) = e.find(key) {
            let end = (i + 140).min(e.len());
            let _ = write!(out, "{} | ", e[i..end].replace('\n', " "));
        }
    }
    if out.is_empty() {
        e.chars().take(220).collect()
    } else {
        out
    }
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

/// mpl-core builds instructions with its own (older) solana types: copy them over byte for byte.
fn from_core(ix: solana_program::instruction::Instruction) -> Instruction {
    Instruction {
        program_id: Pubkey::new_from_array(ix.program_id.to_bytes()),
        accounts: ix
            .accounts
            .into_iter()
            .map(|m| AccountMeta {
                pubkey: Pubkey::new_from_array(m.pubkey.to_bytes()),
                is_signer: m.is_signer,
                is_writable: m.is_writable,
            })
            .collect(),
        data: ix.data,
    }
}
fn cpk(k: &Pubkey) -> solana_program::pubkey::Pubkey {
    solana_program::pubkey::Pubkey::new_from_array(k.to_bytes())
}

fn transfer_sol(from: &Pubkey, to: &Pubkey, lamports: u64) -> Instruction {
    let mut data = 2u32.to_le_bytes().to_vec();
    data.extend_from_slice(&lamports.to_le_bytes());
    Instruction { program_id: system_id(), accounts: vec![AccountMeta::new(*from, true), w(*to)], data }
}

// ---------- program PDAs and instructions ----------

struct Pdas { platform: Pubkey, authority: Pubkey, treasury: Pubkey, dev: Pubkey }

fn loader_id() -> Pubkey {
    Pubkey::from_str("BPFLoaderUpgradeab1e11111111111111111111111").unwrap()
}
fn slot_hashes_id() -> Pubkey {
    Pubkey::from_str("SysvarS1otHashes111111111111111111111111111").unwrap()
}

fn pda(program: &Pubkey, seeds: &[&[u8]]) -> Pubkey {
    Pubkey::find_program_address(seeds, program).0
}

/// PlatformParams: mint fee, treasury share of platform income, platform share of trading fees, min trading fee.
#[derive(Clone, Copy)]
struct Params { fee: u16, treasury_share: u16, sale_fee: u16, min_trade: u16 }
const DEFAULT_PARAMS: Params = Params { fee: 150, treasury_share: 7_000, sale_fee: 150, min_trade: 0 };
fn put_params(data: &mut Vec<u8>, q: Params) {
    for v in [q.fee, q.treasury_share, q.sale_fee, q.min_trade] { data.extend_from_slice(&v.to_le_bytes()); }
}

fn ix_init_platform(p: &Pubkey, d: &Pdas, deployer: &Pubkey, admin: &Pubkey, q: Params) -> Instruction {
    let mut data = disc("init_platform").to_vec();
    put_params(&mut data, q);
    data.extend_from_slice(admin.as_ref());
    let program_data = pda(&loader_id(), &[p.as_ref()]);
    Instruction {
        program_id: *p,
        accounts: vec![ws(*deployer), w(d.platform), r(d.authority), r(d.treasury), r(d.dev), r(*p), r(program_data), r(system_id())],
        data,
    }
}

fn ix_update_platform(p: &Pubkey, d: &Pdas, admin: &Pubkey, q: Params, new_admin: &Pubkey) -> Instruction {
    let mut data = disc("update_platform").to_vec();
    put_params(&mut data, q);
    data.extend_from_slice(new_admin.as_ref());
    Instruction {
        program_id: *p,
        accounts: vec![AccountMeta::new_readonly(*admin, true), w(d.platform), r(d.treasury), r(d.dev)],
        data,
    }
}

fn ix_claim(p: &Pubkey, payer: &Pubkey, asset: &Pubkey, collection: &Pubkey, owner: &Pubkey) -> Instruction {
    let launch = pda(p, &[b"launch", collection.as_ref()]);
    let seal = pda(p, &[b"seal", asset.as_ref()]);
    Instruction {
        program_id: *p,
        accounts: vec![AccountMeta::new_readonly(*payer, true), w(launch), w(seal), r(*asset), w(*owner)],
        data: disc("claim_rewards").to_vec(),
    }
}

#[allow(clippy::too_many_arguments)]
fn ix_create_launch(p: &Pubkey, d: &Pdas, creator: &Pubkey, collection: &Pubkey, name: &str, uri: &str, price: u64, supply: u32, royalty_bps: u16, holder_share_bps: u16) -> Instruction {
    let launch = pda(p, &[b"launch", collection.as_ref()]);
    let mut data = disc("create_launch").to_vec();
    borsh_string(&mut data, name);
    borsh_string(&mut data, uri);
    data.extend_from_slice(&price.to_le_bytes());
    data.extend_from_slice(&supply.to_le_bytes());
    data.extend_from_slice(&royalty_bps.to_le_bytes());
    data.extend_from_slice(&holder_share_bps.to_le_bytes());
    Instruction {
        program_id: *p,
        accounts: vec![ws(*creator), r(d.platform), ws(*collection), w(launch), r(d.authority), r(mpl_core_id()), r(system_id())],
        data,
    }
}

#[allow(clippy::too_many_arguments)]
fn ix_mint_sealed(p: &Pubkey, d: &Pdas, minter: &Pubkey, collection: &Pubkey, asset: &Pubkey, creator: &Pubkey, seal_pub: &[u8; SEAL_LEN]) -> Instruction {
    let launch = pda(p, &[b"launch", collection.as_ref()]);
    let seal = pda(p, &[b"seal", asset.as_ref()]);
    let mut data = disc("mint_sealed").to_vec();
    data.extend_from_slice(seal_pub);
    Instruction {
        program_id: *p,
        accounts: vec![
            ws(*minter), r(d.platform), w(launch), w(*collection), ws(*asset), w(seal),
            r(d.authority), w(*creator), w(d.treasury), w(d.dev),
            w(pda(p, &[b"wallet", launch.as_ref(), minter.as_ref()])), r(mpl_core_id()), r(system_id()),
        ],
        data,
    }
}

fn ix_set_mint_rules(p: &Pubkey, creator: &Pubkey, collection: &Pubkey, start_ts: i64, max_per_wallet: u16) -> Instruction {
    let launch = pda(p, &[b"launch", collection.as_ref()]);
    let mut data = disc("set_mint_rules").to_vec();
    data.extend_from_slice(&start_ts.to_le_bytes());
    data.extend_from_slice(&max_per_wallet.to_le_bytes());
    Instruction { program_id: *p, accounts: vec![AccountMeta::new_readonly(*creator, true), w(launch)], data }
}

fn ix_set_price(p: &Pubkey, creator: &Pubkey, collection: &Pubkey, price: u64) -> Instruction {
    let launch = pda(p, &[b"launch", collection.as_ref()]);
    let mut data = disc("set_price").to_vec();
    data.extend_from_slice(&price.to_le_bytes());
    Instruction { program_id: *p, accounts: vec![AccountMeta::new_readonly(*creator, true), w(launch)], data }
}

fn ix_set_allowlist(p: &Pubkey, creator: &Pubkey, collection: &Pubkey, root: [u8; 32], start_ts: i64, price: u64) -> Instruction {
    let launch = pda(p, &[b"launch", collection.as_ref()]);
    let mut data = disc("set_allowlist").to_vec();
    data.extend_from_slice(&root);
    data.extend_from_slice(&start_ts.to_le_bytes());
    data.extend_from_slice(&price.to_le_bytes());
    borsh_string(&mut data, "https://example.org/allowlist.json");
    Instruction { program_id: *p, accounts: vec![ws(*creator), r(launch), w(pda(p, &[b"allowlist", launch.as_ref()])), r(system_id())], data }
}

#[allow(clippy::too_many_arguments)]
fn ix_mint_allowlist(p: &Pubkey, d: &Pdas, minter: &Pubkey, collection: &Pubkey, asset: &Pubkey, creator: &Pubkey, seal_pub: &[u8; SEAL_LEN], allowance: u16, proof: &[[u8; 32]]) -> Instruction {
    let mut ix = ix_mint_sealed(p, d, minter, collection, asset, creator, seal_pub);
    let launch = pda(p, &[b"launch", collection.as_ref()]);
    let mut data = disc("mint_allowlist").to_vec();
    data.extend_from_slice(seal_pub);
    data.extend_from_slice(&allowance.to_le_bytes());
    data.extend_from_slice(&(proof.len() as u32).to_le_bytes());
    for h in proof { data.extend_from_slice(h); }
    ix.data = data;
    ix.accounts.push(r(pda(p, &[b"allowlist", launch.as_ref()])));
    ix.accounts.push(w(pda(p, &[b"almints", launch.as_ref(), minter.as_ref()])));
    ix
}

fn al_leaf(wallet: &Pubkey, allowance: u16) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update([0u8]); h.update(wallet.as_ref()); h.update(allowance.to_le_bytes());
    h.finalize().into()
}
fn al_parent(a: &[u8; 32], b: &[u8; 32]) -> [u8; 32] {
    let (lo, hi) = if a <= b { (a, b) } else { (b, a) };
    let mut h = Sha256::new();
    h.update([1u8]); h.update(lo); h.update(hi);
    h.finalize().into()
}
/// Returns (root, proof for `leaf`). Leaves sorted, odd one carried up (same as the site).
fn al_tree(leaves: &[[u8; 32]], leaf: &[u8; 32]) -> ([u8; 32], Vec<[u8; 32]>) {
    let mut lv = leaves.to_vec();
    lv.sort();
    let mut i = lv.iter().position(|x| x == leaf).unwrap_or(0);
    let mut proof = vec![];
    while lv.len() > 1 {
        if (i ^ 1) < lv.len() { proof.push(lv[i ^ 1]); }
        lv = lv.chunks(2).map(|c| if c.len() == 2 { al_parent(&c[0], &c[1]) } else { c[0] }).collect();
        i /= 2;
    }
    (lv[0], proof)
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

fn ix_stage(p: &Pubkey, payer: &Pubkey, asset: &Pubkey, nonce: u64, action: &Action, sig: &[u8]) -> Instruction {
    let seal = pda(p, &[b"seal", asset.as_ref()]);
    let intent = pda(p, &[b"intent", seal.as_ref(), payer.as_ref()]);
    let mut data = disc("stage_intent").to_vec();
    data.extend_from_slice(&nonce.to_le_bytes());
    encode_action(&mut data, action);
    data.extend_from_slice(&(sig.len() as u32).to_le_bytes());
    data.extend_from_slice(sig);
    Instruction { program_id: *p, accounts: vec![ws(*payer), r(seal), w(intent), r(system_id())], data }
}

#[allow(clippy::too_many_arguments)]
fn ix_execute(p: &Pubkey, d: &Pdas, executor: &Pubkey, intent_payer: &Pubkey, asset: &Pubkey, collection: &Pubkey, new_owner: &Pubkey, owner: &Pubkey) -> Instruction {
    let launch = pda(p, &[b"launch", collection.as_ref()]);
    let seal = pda(p, &[b"seal", asset.as_ref()]);
    let intent = pda(p, &[b"intent", seal.as_ref(), intent_payer.as_ref()]);
    Instruction {
        program_id: *p,
        accounts: vec![
            ws(*executor), r(d.platform), w(intent), w(*intent_payer), w(seal), w(*asset), w(*collection),
            r(*new_owner), w(launch), w(*owner), r(d.authority), r(mpl_core_id()), r(system_id()),
        ],
        data: disc("execute_intent").to_vec(),
    }
}

#[allow(clippy::too_many_arguments)]
fn ix_buy(p: &Pubkey, d: &Pdas, buyer: &Pubkey, asset: &Pubkey, collection: &Pubkey, seller: &Pubkey, creator: &Pubkey, nonce: u64, max_price: u64, buyer_seal: &[u8; SEAL_LEN]) -> Instruction {
    let launch = pda(p, &[b"launch", collection.as_ref()]);
    let seal = pda(p, &[b"seal", asset.as_ref()]);
    let mut data = disc("buy").to_vec();
    data.extend_from_slice(&nonce.to_le_bytes());
    data.extend_from_slice(&max_price.to_le_bytes());
    data.extend_from_slice(buyer_seal);
    Instruction {
        program_id: *p,
        accounts: vec![
            ws(*buyer), r(d.platform), w(launch), w(seal), w(*asset), w(*collection), w(*seller),
            w(*creator), w(d.treasury), w(d.dev), r(d.authority), r(mpl_core_id()), r(system_id()),
        ],
        data,
    }
}

// ---------- seal signing (with the SpendGuard: one seal, one message) ----------

struct Holder {
    seed: Seed,
    guard: SpendGuard,
}

impl Holder {
    fn load(dir: &PathBuf, name: &str) -> Holder {
        let seed_path = dir.join(format!("{name}-seed.hex"));
        let seed = match std::fs::read_to_string(&seed_path) {
            Ok(s) => Seed::from_hex(s.trim()).expect("bad seed file"),
            Err(_) => {
                let s = Seed::generate().expect("no randomness");
                std::fs::write(&seed_path, s.to_hex()).expect("write seed");
                s
            }
        };
        let guard = SpendGuard::open(dir.join(format!("{name}-spent.log"))).expect("open spend guard");
        Holder { seed, guard }
    }
    fn seal(&self, asset: &Pubkey, nonce: u64) -> [u8; SEAL_LEN] {
        self.seed.seal_key(&asset.to_bytes(), nonce)
    }
    fn sign(&mut self, program: &Pubkey, asset: &Pubkey, nonce: u64, action: Action) -> Vec<u8> {
        let msg = SealMessage { program_id: program.to_bytes(), asset: asset.to_bytes(), nonce, action };
        self.guard.sign(&self.seed, &msg).expect("seal signing refused").to_vec()
    }
}

// ---------- the run ----------

fn main() {
    let home = PathBuf::from(std::env::var("HOME").expect("HOME"));
    let wallet_path = std::env::var("QUMINT_WALLET").map(PathBuf::from).unwrap_or(home.join(".config/solana/id.json"));
    let program_kp = std::env::var("QUMINT_PROGRAM_KEYPAIR").unwrap_or("target/deploy/wintermint-keypair.json".into());
    let rpc_url = std::env::var("QUMINT_RPC").unwrap_or(RPC.into());
    // QUMINT_SMOKE=1: small real-money smoke test (mainnet after deploy). Skips the admin checks,
    // makes a 2-NFT launch called "test", mints, sealed self-transfer, list + buy, sealed transfer,
    // then sends every lamport left on the smoke + buyer keys to QUMINT_SWEEP_TO.
    let smoke = std::env::var("QUMINT_SMOKE").map(|v| v == "1").unwrap_or(false);
    let sweep_to = std::env::var("QUMINT_SWEEP_TO").ok().map(|s| Pubkey::from_str(s.trim()).expect("QUMINT_SWEEP_TO is not an address"));
    if smoke && sweep_to.is_none() { eprintln!("QUMINT_SMOKE needs QUMINT_SWEEP_TO=<address for the leftover SOL>"); std::process::exit(2) }
    let cluster = if rpc_url.contains("devnet") { "?cluster=devnet" } else { "" };

    let seller = read_keypair_file(&wallet_path).expect("can't read wallet ~/.config/solana/id.json");
    let program = read_keypair_file(&program_kp).expect("can't read target/deploy/wintermint-keypair.json; run from the code folder").pubkey();

    let state_dir = home.join(".qumint-prove");
    std::fs::create_dir_all(&state_dir).unwrap();
    let buyer_path = state_dir.join("buyer-wallet.json");
    let buyer = match read_keypair_file(&buyer_path) {
        Ok(k) => k,
        Err(_) => {
            let k = Keypair::new();
            let bytes = k.to_bytes();
            std::fs::write(&buyer_path, format!("{:?}", bytes.to_vec())).unwrap();
            k
        }
    };
    let mut seller_h = Holder::load(&state_dir, "seller");
    let mut buyer_h = Holder::load(&state_dir, "buyer");

    let mut c = Ctx { rpc: RpcClient::new_with_commitment(rpc_url, CommitmentConfig::confirmed()), report: String::new(), passed: 0, failed: 0 };
    let platform_addr = pda(&program, &[b"platform"]);
    // Fee wallets: read them from the platform if it exists, else make throwaway ones.
    let (treasury, dev) = match c.rpc.get_account_data(&platform_addr) {
        Ok(data) if data.len() >= 8 + 32 + 32 + 2 + 2 + 32 => {
            let t = Pubkey::new_from_array(data[40..72].try_into().unwrap());
            let dv = Pubkey::new_from_array(data[76..108].try_into().unwrap());
            (t, dv)
        }
        _ => (Keypair::new().pubkey(), Keypair::new().pubkey()),
    };
    let d = Pdas { platform: platform_addr, authority: pda(&program, &[b"authority"]), treasury, dev };
    let ex = |s: &str| format!("https://explorer.solana.com/tx/{s}{cluster}");

    c.log("QUMINT DEVNET PROOF (experimental, unaudited)");
    c.log(format!("program  {program}"));
    c.log(format!("seller   {} (deployer, admin and creator)", seller.pubkey()));
    c.log(format!("treasury {} (buyback-and-burn)", d.treasury));
    c.log(format!("dev      {}", d.dev));
    c.log(format!("buyer    {} (throwaway)", buyer.pubkey()));
    let bal = c.rpc.get_balance(&seller.pubkey()).unwrap_or(0);
    c.log(format!("balance  {:.3} SOL", bal as f64 / LAMPORTS_PER_SOL as f64));
    if smoke && bal < LAMPORTS_PER_SOL / 25 {
        c.log("Smoke test needs at least 0.04 SOL on the smoke key.");
        std::process::exit(1);
    }
    if !smoke && bal < LAMPORTS_PER_SOL / 2 {
        c.log("Need at least 0.5 devnet SOL in the seller wallet. Get some at https://faucet.solana.com");
        std::process::exit(1);
    }

    // ---- setup: buyer funds, fee wallets, platform, launch, mint ----
    let (buyer_min, buyer_fund) = if smoke { (LAMPORTS_PER_SOL / 100, LAMPORTS_PER_SOL / 50) } else { (LAMPORTS_PER_SOL * 3 / 10, LAMPORTS_PER_SOL * 4 / 10) };
    if c.rpc.get_balance(&buyer.pubkey()).unwrap_or(0) < buyer_min {
        let ix = transfer_sol(&seller.pubkey(), &buyer.pubkey(), buyer_fund);
        if let Err(e) = c.send(&[ix], &seller, &[]) { c.log(format!("setup: funding buyer failed: {}", short(&e))); finish(c) }
    }
    // A brand-new wallet must first hold the rent minimum; tiny fee payments alone would be refused.
    for k in [d.treasury, d.dev] {
        if c.rpc.get_balance(&k).unwrap_or(0) == 0 {
            if let Err(e) = c.send(&[transfer_sol(&seller.pubkey(), &k, LAMPORTS_PER_SOL / 1000)], &seller, &[]) {
                c.log(format!("setup: funding fee wallet failed: {}", short(&e))); finish(c)
            }
        }
    }
    if !smoke {
    c.log("\n-- 0. platform setup is locked to the deployer --");
    if c.rpc.get_account(&d.platform).is_err() {
        let ix = ix_init_platform(&program, &d, &buyer.pubkey(), &buyer.pubkey(), DEFAULT_PARAMS);
        let r = c.send(&[ix], &buyer, &[]);
        c.check("0a a stranger can't set up the platform", r.is_err(), r.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));
        let ix = ix_init_platform(&program, &d, &seller.pubkey(), &seller.pubkey(), DEFAULT_PARAMS);
        match c.send(&[ix], &seller, &[]) {
            Ok(s) => c.check("0b the deployer (upgrade authority) sets it up: 1.5% fee on mints and resales, 70/30 treasury/Quackers rewards", true, ex(&s)),
            Err(e) => { c.check("0b the deployer sets up the platform", false, short(&e)); finish(c) }
        }
    } else {
        c.log("     info: platform already set up (skipping 0a/0b)");
    }
    let r = c.send(&[ix_update_platform(&program, &d, &buyer.pubkey(), Params { fee: 1_000, treasury_share: 10_000, ..DEFAULT_PARAMS }, &buyer.pubkey())], &buyer, &[]);
    c.check("0c a stranger can't change the fee or wallets", r.is_err(), r.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));
    let r = c.send(&[ix_update_platform(&program, &d, &seller.pubkey(), Params { fee: 1_001, ..DEFAULT_PARAMS }, &seller.pubkey())], &seller, &[]);
    c.check("0d mint fee can't go above the 10% cap", r.is_err(), r.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));
    let r = c.send(&[ix_update_platform(&program, &d, &seller.pubkey(), Params { sale_fee: 1_001, ..DEFAULT_PARAMS }, &seller.pubkey())], &seller, &[]);
    c.check("0d resale fee can't go above the 10% cap", r.is_err(), r.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));
    let r = c.send(&[ix_update_platform(&program, &d, &seller.pubkey(), Params { min_trade: 100, ..DEFAULT_PARAMS }, &seller.pubkey())], &seller, &[]);
    c.check("0e the admin can update the platform (min royalty 1%)", r.is_ok(), r.as_ref().map(|s| ex(s)).unwrap_or_else(|e| short(e)));
    let lowc = Keypair::new();
    let r = c.send(&[ix_create_launch(&program, &d, &seller.pubkey(), &lowc.pubkey(), "low fee", "https://x/y.json", 0, 1, 50, 0)], &seller, &[&lowc]);
    c.check("0f a collection can't set a royalty below the minimum", r.is_err(), r.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));
    let r = c.send(&[ix_update_platform(&program, &d, &seller.pubkey(), DEFAULT_PARAMS, &seller.pubkey())], &seller, &[]);
    c.check("0g back to the defaults", r.is_ok(), r.as_ref().map(|s| ex(s)).unwrap_or_else(|e| short(e)));
    } else {
        c.log("\n-- smoke test: skipping the admin checks (0a-0g) --");
    }

    let collection = Keypair::new();
    let price = if smoke { LAMPORTS_PER_SOL / 1000 } else { LAMPORTS_PER_SOL / 100 }; // smoke 0.001 SOL, else 0.01 SOL
    let supply = if smoke { 2 } else { 100 };
    let ix = ix_create_launch(&program, &d, &seller.pubkey(), &collection.pubkey(), "test", "https://example.org/test.json", price, supply, 500, 5_000);
    match c.send(&[ix], &seller, &[&collection]) {
        Ok(s) => c.log(format!("setup: launch + collection {}  {}", collection.pubkey(), ex(&s))),
        Err(e) => { c.log(format!("setup: create_launch failed: {}", short(&e))); finish(c) }
    }

    let asset = Keypair::new();
    let a = asset.pubkey();
    let col = collection.pubkey();
    let seal_pda = pda(&program, &[b"seal", a.as_ref()]);
    let ix = ix_mint_sealed(&program, &d, &seller.pubkey(), &col, &a, &seller.pubkey(), &seller_h.seal(&a, 0));
    let (t0, d0) = (c.rpc.get_balance(&d.treasury).unwrap_or(0), c.rpc.get_balance(&d.dev).unwrap_or(0));
    match c.send(&[ix], &seller, &[&asset]) {
        Ok(s) => c.log(format!("setup: minted sealed NFT {a}  {}", ex(&s))),
        Err(e) => { c.log(format!("setup: mint_sealed failed: {}", short(&e))); finish(c) }
    }
    let (t1, d1) = (c.rpc.get_balance(&d.treasury).unwrap_or(0), c.rpc.get_balance(&d.dev).unwrap_or(0));
    let fee = price * 150 / 10_000;
    let to_treasury = fee * 7_000 / 10_000;
    c.check("fees: 1.5% of the mint price, 70% to the treasury and 30% to the Quackers rewards wallet",
        t1.saturating_sub(t0) == fee - to_treasury && d1.saturating_sub(d0) == to_treasury,
        format!("treasury +{} dev +{} (fee {fee})", t1 as i128 - t0 as i128, d1 as i128 - d0 as i128));
    let owner0 = c.owner_of(&a);
    c.check("mint: owner is the minter", owner0 == Some(seller.pubkey()), format!("owner={owner0:?}"));

    if !smoke {
    // ---- 1. owner's direct Metaplex transfer / burn must fail ----
    c.log("\n-- 1. owner's own Metaplex calls --");
    let ix = from_core(
        mpl_core::instructions::TransferV1Builder::new()
            .asset(cpk(&a)).collection(Some(cpk(&col))).payer(cpk(&seller.pubkey()))
            .new_owner(cpk(&buyer.pubkey())).instruction(),
    );
    let r1 = c.send(&[ix], &seller, &[]);
    c.check("1a owner direct Core transfer FAILS", r1.is_err(), r1.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));
    let ix = from_core(
        mpl_core::instructions::BurnV1Builder::new()
            .asset(cpk(&a)).collection(Some(cpk(&col))).payer(cpk(&seller.pubkey())).instruction(),
    );
    let r2 = c.send(&[ix], &seller, &[]);
    c.check("1b owner direct Core burn FAILS", r2.is_err(), r2.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));

    // ---- 2. no plugin / delegate bypass ----
    c.log("\n-- 2. plugin and delegate tricks --");
    let ix = from_core(
        mpl_core::instructions::UpdatePluginV1Builder::new()
            .asset(cpk(&a)).collection(Some(cpk(&col))).payer(cpk(&seller.pubkey()))
            .plugin(Plugin::PermanentFreezeDelegate(PermanentFreezeDelegate { frozen: false })).instruction(),
    );
    let r = c.send(&[ix], &seller, &[]);
    c.check("2a owner can't unfreeze (update PermanentFreeze)", r.is_err(), r.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));
    let ix = from_core(
        mpl_core::instructions::RemovePluginV1Builder::new()
            .asset(cpk(&a)).collection(Some(cpk(&col))).payer(cpk(&seller.pubkey()))
            .plugin_type(PluginType::PermanentFreezeDelegate).instruction(),
    );
    let r = c.send(&[ix], &seller, &[]);
    c.check("2b owner can't remove PermanentFreeze", r.is_err(), r.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));
    let ix = from_core(
        mpl_core::instructions::RemovePluginV1Builder::new()
            .asset(cpk(&a)).collection(Some(cpk(&col))).payer(cpk(&seller.pubkey()))
            .plugin_type(PluginType::PermanentTransferDelegate).instruction(),
    );
    let r = c.send(&[ix], &seller, &[]);
    c.check("2c owner can't remove PermanentTransfer", r.is_err(), r.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));
    // Owner-managed delegates: adding one may be allowed by Core. What matters is that it can't move or burn.
    let ix = from_core(
        mpl_core::instructions::AddPluginV1Builder::new()
            .asset(cpk(&a)).collection(Some(cpk(&col))).payer(cpk(&seller.pubkey()))
            .plugin(Plugin::TransferDelegate(TransferDelegate {}))
            .init_authority(mpl_core::types::PluginAuthority::Address { address: cpk(&buyer.pubkey()) })
            .instruction(),
    );
    let added_t = c.send(&[ix], &seller, &[]).is_ok();
    c.log(format!("     info: owner adding a TransferDelegate {}", if added_t { "was allowed (checking it can't move the NFT)" } else { "was refused" }));
    if added_t {
        let ix = from_core(
            mpl_core::instructions::TransferV1Builder::new()
                .asset(cpk(&a)).collection(Some(cpk(&col))).payer(cpk(&buyer.pubkey()))
                .authority(Some(cpk(&buyer.pubkey()))).new_owner(cpk(&buyer.pubkey())).instruction(),
        );
        let r = c.send(&[ix], &buyer, &[]);
        c.check("2d added TransferDelegate can't move it", r.is_err(), r.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));
    } else {
        c.check("2d owner can't add a TransferDelegate", true, "refused");
    }
    let ix = from_core(
        mpl_core::instructions::AddPluginV1Builder::new()
            .asset(cpk(&a)).collection(Some(cpk(&col))).payer(cpk(&seller.pubkey()))
            .plugin(Plugin::BurnDelegate(BurnDelegate {}))
            .init_authority(mpl_core::types::PluginAuthority::Address { address: cpk(&buyer.pubkey()) })
            .instruction(),
    );
    let added_b = c.send(&[ix], &seller, &[]).is_ok();
    c.log(format!("     info: owner adding a BurnDelegate {}", if added_b { "was allowed (checking it can't burn the NFT)" } else { "was refused" }));
    if added_b {
        let ix = from_core(
            mpl_core::instructions::BurnV1Builder::new()
                .asset(cpk(&a)).collection(Some(cpk(&col))).payer(cpk(&buyer.pubkey()))
                .authority(Some(cpk(&buyer.pubkey()))).instruction(),
        );
        let r = c.send(&[ix], &buyer, &[]);
        c.check("2e added BurnDelegate can't burn it", r.is_err(), r.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));
    } else {
        c.check("2e owner can't add a BurnDelegate", true, "refused");
    }
    let still = c.owner_of(&a);
    c.check("2  after all tricks: NFT still exists with the same owner", still == Some(seller.pubkey()), format!("owner={still:?}"));

    } // end !smoke (sections 1 + 2)

    // ---- 3 + 4. stage_intent (849-byte arg) and transfer-to-self ----
    c.log("\n-- 3 + 4. sealed transfer to self --");
    let bad = {
        let action = Action::Transfer { new_owner: seller.pubkey().to_bytes(), next_seal: seller_h.seal(&a, 1) };
        // A wrong signature (signed for a different nonce's message, using no real key) must be rejected.
        let ix = ix_stage(&program, &seller.pubkey(), &a, 0, &action, &[7u8; 849]);
        c.send(&[ix], &seller, &[])
    };
    c.check("   junk 849-byte signature is rejected", bad.is_err(), bad.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it was accepted!".into()));

    let action = Action::Transfer { new_owner: seller.pubkey().to_bytes(), next_seal: seller_h.seal(&a, 1) };
    let sig = seller_h.sign(&program, &a, 0, action);
    c.check("   signature is 849 bytes", sig.len() == 849, format!("{} bytes", sig.len()));
    let ix = ix_stage(&program, &seller.pubkey(), &a, 0, &action, &sig);
    let size = c.tx_size(&[ix.clone()], &seller, &[]);
    c.log(format!("     stage_intent transaction size: {size} of 1232 bytes"));
    let r = c.send(&[ix], &seller, &[]);
    c.check("3  stage_intent with the 849-byte signature runs (no stack overflow)", r.is_ok(), r.as_ref().map(|s| ex(s)).unwrap_or_else(|e| short(e)));
    let ix = ix_execute(&program, &d, &seller.pubkey(), &seller.pubkey(), &a, &col, &seller.pubkey(), &seller.pubkey());
    let r = c.send(&[ix], &seller, &[]);
    c.check("4  execute_intent transfer-to-self works", r.is_ok(), r.as_ref().map(|s| ex(s)).unwrap_or_else(|e| short(e)));
    let st = c.seal_state(&seal_pda);
    let own = c.owner_of(&a);
    c.check("4  seal moved to nonce 1, owner unchanged (read from bytes 1..33)", st.map(|s| s.0) == Some(1) && own == Some(seller.pubkey()), format!("nonce={:?} owner={own:?}", st.map(|s| s.0)));

    // replay: the old intent is closed and the old seal no longer matches
    let r = c.send(&[ix_stage(&program, &seller.pubkey(), &a, 0, &action, &sig)], &seller, &[]);
    c.check("   replaying the spent signature is rejected", r.is_err(), r.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it was accepted!".into()));

    // ---- 5. list, then buy with creator == seller == treasury ----
    c.log("\n-- 5. list and buy (creator == seller) --");
    let sale = if smoke { LAMPORTS_PER_SOL / 500 } else { LAMPORTS_PER_SOL / 50 }; // smoke 0.002, else 0.02 SOL
    let action = Action::List { price_lamports: sale, fallback_seal: seller_h.seal(&a, 2) };
    let sig = seller_h.sign(&program, &a, 1, action);
    let r = c.send(&[ix_stage(&program, &seller.pubkey(), &a, 1, &action, &sig)], &seller, &[])
        .and_then(|_| c.send(&[ix_execute(&program, &d, &seller.pubkey(), &seller.pubkey(), &a, &col, &a, &seller.pubkey())], &seller, &[]));
    c.check("   list via seal works", r.is_ok(), r.as_ref().map(|s| ex(s)).unwrap_or_else(|e| short(e)));
    let st = c.seal_state(&seal_pda);
    c.check("   listed at nonce 2", st == Some((2, true)), format!("{st:?}"));

    let seller_before = c.rpc.get_balance(&seller.pubkey()).unwrap_or(0);
    let ix = ix_buy(&program, &d, &buyer.pubkey(), &a, &col, &seller.pubkey(), &seller.pubkey(), 2, sale, &buyer_h.seal(&a, 3));
    let r = c.send(&[ix], &buyer, &[]);
    c.check("5  buy works with duplicate payees", r.is_ok(), r.as_ref().map(|s| ex(s)).unwrap_or_else(|e| short(e)));
    let seller_after = c.rpc.get_balance(&seller.pubkey()).unwrap_or(0);
    let own = c.owner_of(&a);
    // 5% royalty to the creator (== seller) and a separate 1.5% platform fee; since this is the
    // only NFT in the collection, the holders' half of the royalty comes back to the seller too.
    let platform_cut = sale * 150 / 10_000;
    let got = seller_after.saturating_sub(seller_before);
    c.check("5  buyer owns it; seller got the price minus only the 1.5% platform fee", own == Some(buyer.pubkey()) && got + 2 >= sale - platform_cut && got <= sale - platform_cut, format!("owner={own:?} seller +{} lamports", seller_after as i128 - seller_before as i128));

    // ---- 1c. execute_intent really moves it to someone else ----
    c.log("\n-- 1c. sealed transfer to another wallet --");
    let action = Action::Transfer { new_owner: seller.pubkey().to_bytes(), next_seal: seller_h.seal(&a, 4) };
    let sig = buyer_h.sign(&program, &a, 3, action);
    let r = c.send(&[ix_stage(&program, &buyer.pubkey(), &a, 3, &action, &sig)], &buyer, &[])
        .and_then(|_| c.send(&[ix_execute(&program, &d, &buyer.pubkey(), &buyer.pubkey(), &a, &col, &seller.pubkey(), &buyer.pubkey())], &buyer, &[]));
    c.check("1c execute_intent moves the NFT", r.is_ok(), r.as_ref().map(|s| ex(s)).unwrap_or_else(|e| short(e)));
    let own = c.owner_of(&a);
    let st = c.seal_state(&seal_pda);
    c.check("1c new owner set, seals broken = 4", own == Some(seller.pubkey()) && st.map(|s| s.0) == Some(4), format!("owner={own:?} nonce={:?}", st.map(|s| s.0)));

    c.log(format!("\nasset: https://explorer.solana.com/address/{a}{cluster}"));

    if smoke {
        // send everything left back (buyer first, then the smoke key pays its own last fee)
        let to = sweep_to.unwrap();
        c.log("\n-- smoke test: sweep leftovers --");
        for (k, name) in [(&buyer, "buyer"), (&seller, "smoke key")] {
            let b = c.rpc.get_balance(&k.pubkey()).unwrap_or(0);
            if b > 5_000 {
                let r = c.send(&[transfer_sol(&k.pubkey(), &to, b - 5_000)], k, &[]);
                c.check(&format!("sweep {name}: {:.6} SOL -> {to}", (b - 5_000) as f64 / LAMPORTS_PER_SOL as f64), r.is_ok(), r.as_ref().map(|s| ex(s)).unwrap_or_else(|e| short(e)));
            }
        }
        let left = c.rpc.get_balance(&seller.pubkey()).unwrap_or(0) + c.rpc.get_balance(&buyer.pubkey()).unwrap_or(0);
        c.check("smoke keys emptied", left == 0, format!("{left} lamports left"));
        finish(c)
    }

    // ---- 6. generative launch: folder link, NFT #n gets n.json ----
    c.log("\n-- 6. generative collection (folder link) --");
    let gcol = Keypair::new();
    let base = "https://example.org/test/gen/";
    let res = c.send(&[ix_create_launch(&program, &d, &seller.pubkey(), &gcol.pubkey(), "gen proof", base, 0, 3, 0, 0)], &seller, &[&gcol]);
    c.check("6a create generative launch", res.is_ok(), res.as_ref().map(|s| ex(s)).unwrap_or_else(|e| short(e)));
    let cu = c.name_uri(&gcol.pubkey(), true);
    c.check("6a collection uri = folder + collection.json", cu.as_ref().map(|x| x.1.as_str()) == Some("https://example.org/test/gen/collection.json"), format!("{cu:?}"));
    let mut gen_assets = vec![];
    for k in 1..=2u32 {
        let ga = Keypair::new();
        let res = c.send(&[ix_mint_sealed(&program, &d, &seller.pubkey(), &gcol.pubkey(), &ga.pubkey(), &seller.pubkey(), &seller_h.seal(&ga.pubkey(), 0))], &seller, &[&ga]);
        let nu = c.name_uri(&ga.pubkey(), false);
        let want = format!("{base}{k}.json");
        c.check(&format!("6b mint #{k} gets {k}.json"), res.is_ok() && nu.as_ref().map(|x| x.1.clone()) == Some(want), format!("{nu:?} {}", res.as_ref().err().map(|e| short(e)).unwrap_or_default()));
        gen_assets.push(ga.pubkey());
    }

    // ---- 7. hidden reveal ----
    c.log("\n-- 7. hidden reveal --");
    let hcol = Keypair::new();
    let placeholder = "https://example.org/test/hidden.json";
    let res = c.send(&[ix_create_launch(&program, &d, &seller.pubkey(), &hcol.pubkey(), "hidden proof", placeholder, 0, 4, 0, 0)], &seller, &[&hcol]);
    c.check("7a create launch with placeholder", res.is_ok(), res.as_ref().map(|s| ex(s)).unwrap_or_else(|e| short(e)));
    let hl = pda(&program, &[b"launch", hcol.pubkey().as_ref()]);
    let rv = pda(&program, &[b"reveal", hl.as_ref()]);
    let commit = |who: &Keypair| { let mut data = disc("commit_reveal").to_vec(); data.extend_from_slice(&[7u8; 32]);
        Instruction { program_id: program, accounts: vec![ws(who.pubkey()), crate::r(hl), w(rv), crate::r(system_id())], data } };
    let r1 = c.send(&[commit(&buyer)], &buyer, &[]);
    c.check("7b only the creator can commit", r1.is_err(), r1.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));
    let r2 = c.send(&[commit(&seller)], &seller, &[]);
    c.check("7b creator commits provenance", r2.is_ok(), r2.as_ref().map(|s| ex(s)).unwrap_or_else(|e| short(e)));
    let mut hid = vec![];
    for _ in 0..2 {
        let ha = Keypair::new();
        let _ = c.send(&[ix_mint_sealed(&program, &d, &seller.pubkey(), &hcol.pubkey(), &ha.pubkey(), &seller.pubkey(), &seller_h.seal(&ha.pubkey(), 0))], &seller, &[&ha]);
        hid.push(ha.pubkey());
    }
    let nu = c.name_uri(&hid[0], false);
    c.check("7c minted NFTs show the placeholder", nu.as_ref().map(|x| x.1.as_str()) == Some(placeholder), format!("{nu:?}"));
    let reveal_ix = |who: &Keypair, base: &str| { let mut data = disc("reveal").to_vec(); borsh_string(&mut data, base);
        Instruction { program_id: program, accounts: vec![ws(who.pubkey()), crate::r(d.platform), w(hl), w(rv), w(hcol.pubkey()), crate::r(d.authority), crate::r(mpl_core_id()), crate::r(system_id())], data } };
    let rbase = "https://example.org/test/revealed/";
    let r3 = c.send(&[reveal_ix(&buyer, rbase)], &buyer, &[]);
    c.check("7d only the creator can reveal", r3.is_err(), r3.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));
    let r4 = c.send(&[reveal_ix(&seller, rbase)], &seller, &[]);
    c.check("7d creator reveals (step 1: folder link, minting ends)", r4.is_ok(), r4.as_ref().map(|s| ex(s)).unwrap_or_else(|e| short(e)));
    let finalize_ix = |who: &Keypair| Instruction { program_id: program, accounts: vec![AccountMeta::new_readonly(who.pubkey(), true), w(rv), crate::r(slot_hashes_id())], data: disc("finalize_reveal").to_vec() };
    let early_asset = {
        let hs = pda(&program, &[b"seal", hid[0].as_ref()]);
        Instruction { program_id: program, accounts: vec![ws(buyer.pubkey()), crate::r(d.platform), crate::r(hl), crate::r(rv), crate::r(hs), w(hid[0]), w(hcol.pubkey()), crate::r(d.authority), crate::r(mpl_core_id()), crate::r(system_id())], data: disc("reveal_asset").to_vec() }
    };
    let r = c.send(&[early_asset], &buyer, &[]);
    c.check("7d NFTs can't be revealed before the shuffle is final", r.is_err(), r.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));
    let target = c.rpc.get_account_data(&rv).ok().and_then(|x| x.get(8 + 32 + 32 + 1 + 4 + 4 + 1..8 + 32 + 32 + 1 + 4 + 4 + 1 + 8).map(|b| u64::from_le_bytes(b.try_into().unwrap()))).unwrap_or(0);
    c.log(format!("     info: shuffle uses the block hash at slot {target}"));
    while c.rpc.get_slot().unwrap_or(0) <= target + 1 { std::thread::sleep(std::time::Duration::from_millis(400)); }
    let r = c.send(&[finalize_ix(&buyer)], &buyer, &[]);
    c.check("7d anyone can finalize the shuffle once the target block exists", r.is_ok(), r.as_ref().map(|s| ex(s)).unwrap_or_else(|e| short(e)));
    let r = c.send(&[finalize_ix(&seller)], &seller, &[]);
    c.check("7d the shuffle can't be redone", r.is_err(), r.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));
    let cu = c.name_uri(&hcol.pubkey(), true);
    c.check("7d collection now points at the revealed folder", cu.as_ref().map(|x| x.1.as_str()) == Some("https://example.org/test/revealed/collection.json"), format!("{cu:?}"));
    let r5 = c.send(&[reveal_ix(&seller, "https://example.org/other/")], &seller, &[]);
    c.check("7e can't reveal twice", r5.is_err(), r5.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));
    let ha = Keypair::new();
    let r6 = c.send(&[ix_mint_sealed(&program, &d, &seller.pubkey(), &hcol.pubkey(), &ha.pubkey(), &seller.pubkey(), &seller_h.seal(&ha.pubkey(), 0))], &seller, &[&ha]);
    c.check("7f minting is closed after the reveal", r6.is_err(), r6.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));
    let mut files = vec![];
    for h in &hid {
        let hs = pda(&program, &[b"seal", h.as_ref()]);
        let data = disc("reveal_asset").to_vec();
        let ix = Instruction { program_id: program, accounts: vec![ws(buyer.pubkey()), crate::r(d.platform), crate::r(hl), crate::r(rv), crate::r(hs), w(*h), w(hcol.pubkey()), crate::r(d.authority), crate::r(mpl_core_id()), crate::r(system_id())], data };
        let res = c.send(&[ix], &buyer, &[]);
        let nu = c.name_uri(h, false);
        let ok = res.is_ok() && nu.as_ref().map(|x| x.1.starts_with(rbase) && x.1.ends_with(".json")).unwrap_or(false);
        c.check("7g anyone can reveal a frozen NFT; it gets a file from the folder", ok, format!("{nu:?} {}", res.as_ref().err().map(|e| short(e)).unwrap_or_default()));
        files.push(nu.map(|x| x.1).unwrap_or_default());
    }
    c.check("7g the two NFTs got different files", files.len() == 2 && files[0] != files[1], format!("{files:?}"));
    let own = c.owner_of(&hid[0]);
    c.check("7h revealed NFT still owned by the minter", own == Some(seller.pubkey()), format!("{own:?}"));

    // ---- 8. holder rewards: the creator passes their whole trading-fee part to holders ----
    c.log("\n-- 8. holder rewards --");
    let rcol = Keypair::new();
    let rc = rcol.pubkey();
    let res = c.send(&[ix_create_launch(&program, &d, &seller.pubkey(), &rc, "rewards proof", "https://example.org/r.json", LAMPORTS_PER_SOL / 100, 3, 1_000, 10_000)], &seller, &[&rcol]);
    c.check("8a launch with a 10% trading fee, 100% of the creator part to holders", res.is_ok(), res.as_ref().map(|s| ex(s)).unwrap_or_else(|e| short(e)));
    let mut hsd = disc("set_holder_share").to_vec();
    hsd.extend_from_slice(&0u16.to_le_bytes());
    let r = c.send(&[Instruction { program_id: program, accounts: vec![AccountMeta::new_readonly(seller.pubkey(), true), w(pda(&program, &[b"launch", rc.as_ref()]))], data: hsd }], &seller, &[]);
    c.check("8a the creator can't change the holder share after launch (no such instruction)", r.is_err(), r.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));
    let x = Keypair::new();
    let y = Keypair::new();
    let r1 = c.send(&[ix_mint_sealed(&program, &d, &seller.pubkey(), &rc, &x.pubkey(), &seller.pubkey(), &seller_h.seal(&x.pubkey(), 0))], &seller, &[&x]);
    let r2 = c.send(&[ix_mint_sealed(&program, &d, &buyer.pubkey(), &rc, &y.pubkey(), &seller.pubkey(), &buyer_h.seal(&y.pubkey(), 0))], &buyer, &[&y]);
    c.check("8b two NFTs minted (seller has X, buyer has Y)", r1.is_ok() && r2.is_ok(), format!("{} {}", r1.as_ref().err().map(|e| short(e)).unwrap_or_default(), r2.as_ref().err().map(|e| short(e)).unwrap_or_default()));
    let xk = x.pubkey();
    let r = c.send(&[ix_claim(&program, &seller.pubkey(), &y.pubkey(), &rc, &buyer.pubkey())], &seller, &[]);
    c.check("8c nothing to claim before any sale", r.is_err(), r.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));
    let price8 = LAMPORTS_PER_SOL / 10;
    let action = Action::List { price_lamports: price8, fallback_seal: seller_h.seal(&xk, 1) };
    let sig = seller_h.sign(&program, &xk, 0, action);
    let r = c.send(&[ix_stage(&program, &seller.pubkey(), &xk, 0, &action, &sig)], &seller, &[])
        .and_then(|_| c.send(&[ix_execute(&program, &d, &seller.pubkey(), &seller.pubkey(), &xk, &rc, &xk, &seller.pubkey())], &seller, &[]));
    c.check("8d X listed at 0.1 SOL", r.is_ok(), r.as_ref().map(|s| ex(s)).unwrap_or_else(|e| short(e)));
    let launch8 = pda(&program, &[b"launch", rc.as_ref()]);
    let l0 = c.rpc.get_balance(&launch8).unwrap_or(0);
    let r = c.send(&[ix_buy(&program, &d, &buyer.pubkey(), &xk, &rc, &seller.pubkey(), &seller.pubkey(), 1, price8, &buyer_h.seal(&xk, 2))], &buyer, &[]);
    c.check("8e buyer buys X", r.is_ok(), r.as_ref().map(|s| ex(s)).unwrap_or_else(|e| short(e)));
    let l1 = c.rpc.get_balance(&launch8).unwrap_or(0);
    let holders = price8 / 10; // 10% royalty, all of it shared with holders (no platform cut)
    c.check("8e half the holder pool stays for Y (X's half went to the seller at the sale)", l1 - l0 == holders / 2, format!("pool +{} (expected {})", l1 as i128 - l0 as i128, holders / 2));
    let r = c.send(&[ix_claim(&program, &seller.pubkey(), &y.pubkey(), &rc, &seller.pubkey())], &seller, &[]);
    c.check("8f rewards can't be sent to someone who isn't the owner", r.is_err(), r.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));
    // Y still has unclaimed rewards. Its owner sends it on with a sealed transfer, executing it himself
    // (the normal site flow). The rewards must go to him as the NFT leaves, in the same transaction.
    let yk = y.pubkey();
    let action = Action::Transfer { new_owner: seller.pubkey().to_bytes(), next_seal: seller_h.seal(&yk, 1) };
    let sig = buyer_h.sign(&program, &yk, 0, action);
    let p0 = c.rpc.get_balance(&launch8).unwrap_or(0);
    let r = c.send(&[ix_stage(&program, &buyer.pubkey(), &yk, 0, &action, &sig)], &buyer, &[])
        .and_then(|_| c.send(&[ix_execute(&program, &d, &buyer.pubkey(), &buyer.pubkey(), &yk, &rc, &seller.pubkey(), &buyer.pubkey())], &buyer, &[]));
    let p1 = c.rpc.get_balance(&launch8).unwrap_or(0);
    c.check("8g the owner sends Y (unclaimed rewards waiting) and executes it himself; the rewards go to him on the way out",
        r.is_ok() && p0 - p1 == holders / 2 && c.owner_of(&yk) == Some(seller.pubkey()),
        format!("pool -{} (expected {}) {}", p0 as i128 - p1 as i128, holders / 2, r.as_ref().map(|s| ex(s)).unwrap_or_else(|e| short(e))));
    let r = c.send(&[ix_claim(&program, &seller.pubkey(), &yk, &rc, &seller.pubkey())], &seller, &[]);
    c.check("8h the new owner of Y gets nothing from before they owned it", r.is_err(), r.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));
    let r = c.send(&[ix_claim(&program, &seller.pubkey(), &xk, &rc, &buyer.pubkey())], &seller, &[]);
    c.check("8h the buyer of X gets nothing from before they owned it", r.is_err(), r.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));

    // ---- 9. anti-bot mint rules: start time + per-wallet limit ----
    c.log("\n-- 9. mint rules --");
    let mcol = Keypair::new();
    let mc = mcol.pubkey();
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|t| t.as_secs() as i64).unwrap_or(0);
    let res = c.send(&[
        ix_create_launch(&program, &d, &seller.pubkey(), &mc, "rules proof", "https://example.org/m.json", LAMPORTS_PER_SOL / 100, 5, 500, 0),
        ix_set_mint_rules(&program, &seller.pubkey(), &mc, now + 3600, 1),
    ], &seller, &[&mcol]);
    c.check("9a launch with minting opening in 1 hour, 1 per wallet (one transaction)", res.is_ok(), res.as_ref().map(|s| ex(s)).unwrap_or_else(|e| short(e)));
    let mint9 = |c: &Ctx, who: &Keypair, h: &Holder| {
        let a = Keypair::new();
        c.send(&[ix_mint_sealed(&program, &d, &who.pubkey(), &mc, &a.pubkey(), &seller.pubkey(), &h.seal(&a.pubkey(), 0))], who, &[&a])
    };
    let r = mint9(&c, &buyer, &buyer_h);
    c.check("9b mint before the start time is refused", r.as_ref().err().map(|e| e.contains("0x1781")).unwrap_or(false), r.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));
    let r = c.send(&[ix_set_mint_rules(&program, &buyer.pubkey(), &mc, 0, 0)], &buyer, &[]);
    c.check("9c only the creator can change the rules", r.is_err(), r.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));
    let r = c.send(&[ix_set_mint_rules(&program, &seller.pubkey(), &mc, 0, 1)], &seller, &[]);
    c.check("9d creator opens minting now", r.is_ok(), r.as_ref().map(|s| ex(s)).unwrap_or_else(|e| short(e)));
    let launch9 = pda(&program, &[b"launch", mc.as_ref()]);
    let counter = pda(&program, &[b"wallet", launch9.as_ref(), buyer.pubkey().as_ref()]);
    let pre = c.send(&[transfer_sol(&seller.pubkey(), &counter, 1_000_000)], &seller, &[]);
    let r = mint9(&c, &buyer, &buyer_h);
    c.check("9e first mint works (even with SOL sent to the counter address in advance)", pre.is_ok() && r.is_ok(), r.as_ref().map(|s| ex(s)).unwrap_or_else(|e| short(e)));
    let r = mint9(&c, &buyer, &buyer_h);
    c.check("9f second mint from the same wallet is refused", r.as_ref().err().map(|e| e.contains("0x1782")).unwrap_or(false), r.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));
    let r = mint9(&c, &seller, &seller_h);
    c.check("9g another wallet can still mint", r.is_ok(), r.as_ref().map(|s| ex(s)).unwrap_or_else(|e| short(e)));
    let r = c.send(&[ix_set_mint_rules(&program, &seller.pubkey(), &mc, 0, 2)], &seller, &[])
        .and_then(|_| mint9(&c, &buyer, &buyer_h));
    c.check("9h creator raises the limit to 2; the wallet can mint once more", r.is_ok(), r.as_ref().map(|s| ex(s)).unwrap_or_else(|e| short(e)));
    let r = mint9(&c, &buyer, &buyer_h);
    c.check("9h ...and no more", r.as_ref().err().map(|e| e.contains("0x1782")).unwrap_or(false), r.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));
    // the creator can only LOWER the price (a raise could overcharge a minter mid-flight); nobody else can change it
    let price_now = |c: &Ctx| c.rpc.get_account_data(&launch9).ok().and_then(|d| d.get(72..80).map(|b| u64::from_le_bytes(b.try_into().unwrap()))).unwrap_or(0);
    let r = c.send(&[ix_set_price(&program, &seller.pubkey(), &mc, LAMPORTS_PER_SOL / 50)], &seller, &[]);
    let p9 = price_now(&c);
    c.check("9i creator can't raise the price 0.01 -> 0.02 SOL", r.as_ref().err().map(|e| e.contains("0x1787")).unwrap_or(false) && p9 == LAMPORTS_PER_SOL / 100, format!("price still {p9} lamports; {}", r.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into())));
    let r = c.send(&[ix_set_price(&program, &seller.pubkey(), &mc, LAMPORTS_PER_SOL / 100)], &seller, &[]);
    c.check("9i same price again is refused", r.as_ref().err().map(|e| e.contains("0x1787")).unwrap_or(false), r.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));
    let r = c.send(&[ix_set_price(&program, &buyer.pubkey(), &mc, LAMPORTS_PER_SOL / 1000)], &buyer, &[]);
    c.check("9j only the creator can change the price", r.is_err(), r.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));
    let r = c.send(&[ix_set_price(&program, &seller.pubkey(), &mc, LAMPORTS_PER_SOL / 250)], &seller, &[]);
    let p9 = price_now(&c);
    c.check("9k creator lowers the price 0.01 -> 0.004 SOL", r.is_ok() && p9 == LAMPORTS_PER_SOL / 250, format!("price now {p9} lamports"));
    let r = mint9(&c, &seller, &seller_h);
    c.check("9l minting still works at the new price", r.is_ok(), r.as_ref().map(|s| ex(s)).unwrap_or_else(|e| short(e)));

    // ---- 10. allowlist mint ----
    c.log("\n-- 10. allowlist --");
    let acol = Keypair::new();
    let ac = acol.pubkey();
    let stranger = Pubkey::new_unique();
    let leaves = [al_leaf(&buyer.pubkey(), 2), al_leaf(&stranger, 1), al_leaf(&Pubkey::new_unique(), 5)];
    let (root, proof_b) = al_tree(&leaves, &leaves[0]);
    let al_price = LAMPORTS_PER_SOL / 200;
    let res = c.send(&[
        ix_create_launch(&program, &d, &seller.pubkey(), &ac, "allowlist proof", "https://example.org/a.json", LAMPORTS_PER_SOL / 100, 10, 500, 0),
        ix_set_mint_rules(&program, &seller.pubkey(), &ac, now + 3600, 1),
        ix_set_allowlist(&program, &seller.pubkey(), &ac, root, 0, al_price),
    ], &seller, &[&acol]);
    c.check("10a launch + public in 1 hour + allowlist open now at 0.005 SOL (one transaction)", res.is_ok(), res.as_ref().map(|s| ex(s)).unwrap_or_else(|e| short(e)));
    let mint_al = |c: &Ctx, who: &Keypair, h: &Holder, allowance: u16, proof: &[[u8; 32]]| {
        let a = Keypair::new();
        c.send(&[ix_mint_allowlist(&program, &d, &who.pubkey(), &ac, &a.pubkey(), &seller.pubkey(), &h.seal(&a.pubkey(), 0), allowance, proof)], who, &[&a])
    };
    let mint_pub = |c: &Ctx, who: &Keypair, h: &Holder| {
        let a = Keypair::new();
        c.send(&[ix_mint_sealed(&program, &d, &who.pubkey(), &ac, &a.pubkey(), &seller.pubkey(), &h.seal(&a.pubkey(), 0))], who, &[&a])
    };
    let r = mint_pub(&c, &buyer, &buyer_h);
    c.check("10b public mint before public start is refused", r.as_ref().err().map(|e| e.contains("0x1781")).unwrap_or(false), r.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));
    let r = mint_al(&c, &seller, &seller_h, 2, &proof_b);
    c.check("10c a wallet not on the list can't use someone else's proof", r.as_ref().err().map(|e| e.contains("0x1784")).unwrap_or(false), r.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));
    let r = mint_al(&c, &buyer, &buyer_h, 3, &proof_b);
    c.check("10d a listed wallet can't claim a bigger allowance", r.as_ref().err().map(|e| e.contains("0x1784")).unwrap_or(false), r.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));
    let s0 = c.rpc.get_balance(&seller.pubkey()).unwrap_or(0);
    let r = mint_al(&c, &buyer, &buyer_h, 2, &proof_b);
    let s1 = c.rpc.get_balance(&seller.pubkey()).unwrap_or(0);
    let want = al_price - al_price * 150 / 10_000;
    c.check("10e listed wallet mints at the allowlist price; creator gets 98.5% of it", r.is_ok() && s1 - s0 == want, format!("creator +{} (want {}) {}", s1 as i128 - s0 as i128, want, r.as_ref().err().map(|e| short(e)).unwrap_or_default()));
    let r = mint_al(&c, &buyer, &buyer_h, 2, &proof_b);
    c.check("10f second allowlist mint (allowance 2) works", r.is_ok(), r.as_ref().map(|s| ex(s)).unwrap_or_else(|e| short(e)));
    let r = mint_al(&c, &buyer, &buyer_h, 2, &proof_b);
    c.check("10f ...third is refused", r.as_ref().err().map(|e| e.contains("0x1782")).unwrap_or(false), r.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));
    let r = c.send(&[ix_set_allowlist(&program, &buyer.pubkey(), &ac, [9; 32], 0, 0)], &buyer, &[]);
    c.check("10g only the creator can change the allowlist", r.is_err(), r.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));
    let r = c.send(&[ix_set_mint_rules(&program, &seller.pubkey(), &ac, 0, 1)], &seller, &[]);
    let r2 = mint_al(&c, &buyer, &buyer_h, 2, &proof_b);
    c.check("10h once public minting opens, the allowlist window is closed", r.is_ok() && r2.as_ref().err().map(|e| e.contains("0x1785")).unwrap_or(false), r2.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));
    let r = mint_pub(&c, &buyer, &buyer_h);
    c.check("10i public mint works, and allowlist mints didn't use up the public limit", r.is_ok(), r.as_ref().map(|s| ex(s)).unwrap_or_else(|e| short(e)));

    // ---- 11. platform rewards pool -> one collection's holders (Quantum Quackers) ----
    c.log("\n-- 11. platform rewards pool --");
    let pool = pda(&program, &[b"pool"]);
    let rlaunch = pda(&program, &[b"launch", rc.as_ref()]);
    let ix_set_pool = |admin: &Pubkey| Instruction { program_id: program, accounts: vec![AccountMeta::new(*admin, true), AccountMeta::new_readonly(d.platform, false), w(pool), AccountMeta::new_readonly(rlaunch, false), AccountMeta::new_readonly(Pubkey::default(), false)], data: disc("set_rewards_pool").to_vec() };
    let ix_dist = |launch: Pubkey| Instruction { program_id: program, accounts: vec![w(pool), w(launch)], data: disc("distribute_pool").to_vec() };
    // Fees reach the pool address by plain transfers, possibly before the pool is set up.
    let fees_in = LAMPORTS_PER_SOL / 100;
    let mut td = 2u32.to_le_bytes().to_vec();
    td.extend_from_slice(&fees_in.to_le_bytes());
    let tx_ix = Instruction { program_id: Pubkey::default(), accounts: vec![AccountMeta::new(buyer.pubkey(), true), w(pool)], data: td };
    let had = c.rpc.get_balance(&pool).unwrap_or(0);
    let r = c.send(&[tx_ix], &buyer, &[]);
    c.check("11a fees can arrive at the pool address before it is set up", r.is_ok(), r.as_ref().map(|s| ex(s)).unwrap_or_else(|e| short(e)));
    let r = c.send(&[ix_set_pool(&buyer.pubkey())], &buyer, &[]);
    c.check("11b a stranger can't point the pool at a collection", r.is_err(), r.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));
    let r = c.send(&[ix_set_pool(&seller.pubkey())], &seller, &[]);
    let after = c.rpc.get_balance(&pool).unwrap_or(0);
    c.check("11c the admin points the pool at the rewards collection; the fees already there are kept", r.is_ok() && after >= had + fees_in, format!("pool {} lamports {}", after, r.as_ref().err().map(|e| short(e)).unwrap_or_default()));
    let r = c.send(&[ix_dist(pda(&program, &[b"launch", col.as_ref()]))], &buyer, &[]);
    c.check("11d the pool can't be paid out to another collection", r.is_err(), r.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));
    // The pool only pays out once its collection has finished minting (2 of 3 minted here),
    // so early minters can't take everything collected so far.
    let r = c.send(&[ix_dist(rlaunch)], &buyer, &[]);
    c.check("11d the pool can't be paid out while the collection is still minting (2 of 3)", r.as_ref().err().map(|e| e.contains("0x1786")).unwrap_or(false), r.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));
    let z = Keypair::new();
    let r = c.send(&[ix_mint_sealed(&program, &d, &buyer.pubkey(), &rc, &z.pubkey(), &seller.pubkey(), &buyer_h.seal(&z.pubkey(), 0))], &buyer, &[&z]);
    c.check("11d the last NFT is minted (3 of 3, sold out)", r.is_ok(), r.as_ref().map(|s| ex(s)).unwrap_or_else(|e| short(e)));
    let after = c.rpc.get_balance(&pool).unwrap_or(0); // includes the pool's share of that mint's fee
    let keep = c.rpc.get_minimum_balance_for_rent_exemption(8 + 41).unwrap_or(0);
    let amount = after.saturating_sub(keep);
    let paid_stat = |c: &Ctx| c.rpc.get_account_data(&pool).ok().filter(|d| d.len() >= 49).map(|d| u64::from_le_bytes(d[41..49].try_into().unwrap()));
    // The pool's paid-out stat is a lifetime total (earlier runs on the same program count too), so compare before/after.
    let paid0 = paid_stat(&c).unwrap_or(0);
    let l0 = c.rpc.get_balance(&rlaunch).unwrap_or(0);
    let r = c.send(&[ix_dist(rlaunch)], &buyer, &[]);
    let l1 = c.rpc.get_balance(&rlaunch).unwrap_or(0);
    c.check("11e anyone can move the pool into that collection's holder rewards", r.is_ok() && l1 - l0 == amount, format!("collection +{} (expected {amount}) {}", l1 as i128 - l0 as i128, r.as_ref().err().map(|e| short(e)).unwrap_or_default()));
    let paid = paid_stat(&c);
    c.check("11e the pool records what it has paid out (public stat)", paid == Some(paid0 + amount), format!("{paid:?} (was {paid0}, +{amount} expected)"));
    // Y moved from the buyer to the seller in 8g, so the seller is its owner now. The buyer presses
    // claim (and pays the network fee), so the seller's balance changes by the reward only.
    let b0 = c.rpc.get_balance(&seller.pubkey()).unwrap_or(0);
    let r = c.send(&[ix_claim(&program, &buyer.pubkey(), &y.pubkey(), &rc, &seller.pubkey())], &buyer, &[]);
    let b1 = c.rpc.get_balance(&seller.pubkey()).unwrap_or(0);
    let share = amount / 3;
    c.check("11f each NFT claims an even share (3 minted)", r.is_ok() && b1 - b0 + 1 >= share && b1 - b0 <= share, format!("owner +{} (share {share}) {}", b1 as i128 - b0 as i128, r.as_ref().err().map(|e| short(e)).unwrap_or_default()));
    let r = c.send(&[ix_dist(rlaunch)], &buyer, &[]);
    c.check("11g nothing left to move twice", r.is_err(), r.as_ref().err().map(|e| short(e)).unwrap_or_else(|| "it went through!".into()));

    // ---- 12. QUMINT token features ----
    token_checks::run(&mut c, &program, &d, &seller, &buyer, &mut seller_h, &mut buyer_h, &rc);
    finish(c)
}

fn finish(mut c: Ctx) -> ! {
    let summary = format!("\nRESULT: {} passed, {} failed", c.passed, c.failed);
    c.log(&summary);
    let _ = std::fs::write("prove-report.txt", &c.report);
    println!("Report saved to prove-report.txt");
    std::process::exit(if c.failed == 0 && c.passed > 0 { 0 } else { 1 })
}
