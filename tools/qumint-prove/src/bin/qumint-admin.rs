//! qumint-admin: one-time platform setup and read-back, for devnet or mainnet.
//! EXPERIMENTAL, UNAUDITED.
//!
//!   qumint-admin show
//!   qumint-admin init <ADMIN> <BUYBACK_WALLET> <TREASURY_WALLET> <MINT_FEE_BPS> <TREASURY_SHARE_BPS> <SALE_FEE_BPS> <MIN_ROYALTY_BPS>
//!   qumint-admin update-tx <ADMIN> <BUYBACK_WALLET> <TREASURY_WALLET> <MINT_FEE_BPS> <TREASURY_SHARE_BPS> <SALE_FEE_BPS> <MIN_ROYALTY_BPS> <NEW_ADMIN>
//!
//! Env: QUMINT_RPC (default devnet), QUMINT_WALLET (signer for init; default ~/.config/solana/id.json),
//!      QUMINT_PROGRAM_KEYPAIR (default target/deploy/wintermint-keypair.json) or QUMINT_PROGRAM_ID.
//! `init` must be signed by the program's upgrade authority (the deployer), before the handoff.
//! `update-tx` doesn't send anything: it prints the instruction for a Squads transaction.

use std::path::PathBuf;
use std::str::FromStr;

use sha2::{Digest, Sha256};
use solana_commitment_config::CommitmentConfig;
use solana_instruction::{AccountMeta, Instruction};
use solana_keypair::read_keypair_file;
use solana_pubkey::Pubkey;
use solana_rpc_client::rpc_client::RpcClient;
use solana_signer::Signer;
use solana_transaction::Transaction;

fn disc(name: &str) -> [u8; 8] {
    Sha256::digest(format!("global:{name}").as_bytes())[..8].try_into().unwrap()
}
fn pk(s: &str) -> Pubkey {
    Pubkey::from_str(s).unwrap_or_else(|_| die(&format!("not a valid address: {s}")))
}
fn die(m: &str) -> ! {
    eprintln!("STOPPED: {m}");
    std::process::exit(1)
}
fn num(s: &str, max: u16, what: &str) -> u16 {
    let n: u16 = s.parse().unwrap_or_else(|_| die(&format!("{what} must be a whole number")));
    if n > max { die(&format!("{what} must be at most {max}")) }
    n
}

/// MINT_FEE_BPS (max 1000), TREASURY_SHARE_BPS (max 10000), SALE_FEE_BPS (max 1000), MIN_ROYALTY_BPS (max 1000)
fn read_params(a: &[String]) -> Vec<u8> {
    let caps = [(1_000, "MINT_FEE_BPS"), (10_000, "TREASURY_SHARE_BPS"), (5_000, "TRADE_SHARE_BPS"), (1_000, "MIN_TRADE_FEE_BPS")];
    let mut out = vec![];
    for (v, (max, what)) in a.iter().zip(caps) {
        out.extend_from_slice(&num(v, max, what).to_le_bytes());
    }
    out
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let home = PathBuf::from(std::env::var("HOME").unwrap_or_default());
    let rpc_url = std::env::var("QUMINT_RPC").unwrap_or("https://api.devnet.solana.com".into());
    let program = match std::env::var("QUMINT_PROGRAM_ID") {
        Ok(s) => pk(&s),
        Err(_) => {
            let p = std::env::var("QUMINT_PROGRAM_KEYPAIR").unwrap_or("target/deploy/wintermint-keypair.json".into());
            read_keypair_file(&p).unwrap_or_else(|_| die(&format!("can't read {p}"))).pubkey()
        }
    };
    let rpc = RpcClient::new_with_commitment(rpc_url.clone(), CommitmentConfig::confirmed());
    let platform = Pubkey::find_program_address(&[b"platform"], &program).0;
    let authority = Pubkey::find_program_address(&[b"authority"], &program).0;
    let loader = pk("BPFLoaderUpgradeab1e11111111111111111111111");
    let program_data = Pubkey::find_program_address(&[program.as_ref()], &loader).0;
    let pool = Pubkey::find_program_address(&[b"pool"], &program).0;

    match args.first().map(String::as_str) {
        Some("show") => {
            println!("program   {program}");
            println!("platform  {platform}");
            match rpc.get_account_data(&platform) {
                Ok(d) if d.len() >= 8 + 32 + 32 + 2 + 2 + 32 + 2 + 2 + 2 => {
                    let key = |a: usize| Pubkey::new_from_array(d[a..a + 32].try_into().unwrap());
                    let u16at = |a: usize| u16::from_le_bytes(d[a..a + 2].try_into().unwrap());
                    let pct = |b: u16| b as f64 / 100.0;
                    let (fee, tshare, trade, mint_min) = (u16at(72), u16at(108), u16at(110), u16at(112));
                    println!("admin     {}", key(8));
                    println!("buyback   {}  ({}% of platform income)", key(40), pct(10_000 - tshare));
                    println!("treasury  {}  ({}% of platform income)", key(76), pct(tshare));
                    println!("mint fee  {fee} bps = {}% of each mint", pct(fee));
                    println!("sale fee  {trade} bps = {}% of each resale (separate from the creator royalty)", pct(trade));
                    println!("min fee   collections must set a royalty of at least {}%", pct(mint_min));
                }
                Ok(_) => println!("platform account has an unexpected size (old program?)"),
                Err(_) => println!("platform NOT set up yet"),
            }
            match rpc.get_account(&pool) {
                Ok(a) if a.owner == program && a.data.len() >= 49 => println!("rewards pool {pool}  -> collection launch {}  ({} lamports, {} paid out so far)", Pubkey::new_from_array(a.data[8..40].try_into().unwrap()), a.lamports, u64::from_le_bytes(a.data[41..49].try_into().unwrap())),
                Ok(a) => println!("rewards pool {pool}  (not pointed at a collection yet; {} lamports waiting)", a.lamports),
                Err(_) => println!("rewards pool {pool}  (empty)"),
            }
            match rpc.get_account_data(&program_data) {
                Ok(d) if d.len() >= 45 => {
                    let ua = if d[12] == 1 { Pubkey::new_from_array(d[13..45].try_into().unwrap()).to_string() } else { "NONE (immutable)".into() };
                    println!("upgrade authority {ua}");
                    println!("program size      {} bytes", d.len() - 45);
                }
                _ => println!("program data not found"),
            }
        }
        Some("init") if args.len() == 8 => {
            let use_pool = args[2] == "pool";
            let (admin, buyback, treasury) = (pk(&args[1]), if use_pool { pool } else { pk(&args[2]) }, pk(&args[3]));
            let params = read_params(&args[4..8]);
            for (name, k) in [("rewards", buyback), ("treasury", treasury)] {
                if use_pool && k == pool { continue; }
                if rpc.get_balance(&k).unwrap_or(0) == 0 {
                    die(&format!("the {name} wallet {k} has 0 SOL. Send it 0.001 SOL first, or the first small fee payments into it will fail."));
                }
            }
            let wallet = std::env::var("QUMINT_WALLET").map(PathBuf::from).unwrap_or(home.join(".config/solana/id.json"));
            let signer = read_keypair_file(&wallet).unwrap_or_else(|_| die("can't read the deployer key"));
            let mut data = disc("init_platform").to_vec();
            data.extend_from_slice(&params);
            data.extend_from_slice(admin.as_ref());
            let ix = Instruction {
                program_id: program,
                accounts: vec![
                    AccountMeta::new(signer.pubkey(), true), AccountMeta::new(platform, false),
                    AccountMeta::new_readonly(authority, false), AccountMeta::new_readonly(buyback, false),
                    AccountMeta::new_readonly(treasury, false), AccountMeta::new_readonly(program, false),
                    AccountMeta::new_readonly(program_data, false), AccountMeta::new_readonly(Pubkey::default(), false),
                ],
                data,
            };
            let mut ixs = vec![];
            if use_pool && rpc.get_balance(&pool).unwrap_or(0) == 0 {
                // The pool address must hold the rent minimum before the first small fee arrives.
                let mut td = 2u32.to_le_bytes().to_vec();
                td.extend_from_slice(&1_000_000u64.to_le_bytes());
                ixs.push(Instruction { program_id: Pubkey::default(), accounts: vec![AccountMeta::new(signer.pubkey(), true), AccountMeta::new(pool, false)], data: td });
            }
            ixs.push(ix);
            let bh = rpc.get_latest_blockhash().unwrap_or_else(|e| die(&e.to_string()));
            let tx = Transaction::new_signed_with_payer(&ixs, Some(&signer.pubkey()), &[&signer], bh);
            match rpc.send_and_confirm_transaction_with_spinner(&tx) {
                Ok(s) => println!("platform set up. tx {s}"),
                Err(e) => die(&format!("init failed: {e}")),
            }
        }
        Some("update-tx") if args.len() == 9 || args.len() == 10 => {
            let (admin, buyback, treasury, new_admin) = (pk(&args[1]), pk(&args[2]), pk(&args[3]), pk(&args[8]));
            // Changing the admin takes effect at once and the new admin does not sign: a wrong address
            // locks the admin role for good. Keep the same admin unless the change is spelled out.
            if new_admin != admin && args.get(9).map(String::as_str) != Some("CHANGE-ADMIN") {
                die(&format!("NEW_ADMIN ({new_admin}) differs from ADMIN ({admin}). A wrong address here loses the admin role for good. If you mean it, check every character and add the word CHANGE-ADMIN at the end."));
            }
            let params = read_params(&args[4..8]);
            let mut data = disc("update_platform").to_vec();
            data.extend_from_slice(&params);
            data.extend_from_slice(new_admin.as_ref());
            println!("program id: {program}");
            println!("accounts (in order):");
            println!("  1. {admin}  signer (the Squads vault)");
            println!("  2. {platform}  writable");
            println!("  3. {buyback}");
            println!("  4. {treasury}");
            println!("data (hex): {}", data.iter().map(|b| format!("{b:02x}")).collect::<String>());
        }
        Some("pool-tx") if args.len() == 3 => {
            let (admin, collection) = (pk(&args[1]), pk(&args[2]));
            let launch = Pubkey::find_program_address(&[b"launch", collection.as_ref()], &program).0;
            println!("program id: {program}");
            println!("accounts (in order):");
            println!("  1. {admin}  signer, writable (the Squads vault; pays ~0.001 SOL rent)");
            println!("  2. {platform}");
            println!("  3. {pool}  writable");
            println!("  4. {launch}  (launch of collection {collection})");
            println!("  5. 11111111111111111111111111111111");
            println!("data (hex): {}", disc("set_rewards_pool").iter().map(|b| format!("{b:02x}")).collect::<String>());
        }
        _ => {
            eprintln!("usage:\n  qumint-admin show\n  qumint-admin init <ADMIN> <REWARDS|pool> <TREASURY> <MINT_FEE_BPS> <TREASURY_SHARE_BPS> <SALE_FEE_BPS> <MIN_ROYALTY_BPS>\n  qumint-admin update-tx <ADMIN> <BUYBACK> <TREASURY> <MINT_FEE_BPS> <TREASURY_SHARE_BPS> <SALE_FEE_BPS> <MIN_ROYALTY_BPS> <NEW_ADMIN>\n  qumint-admin pool-tx <ADMIN> <COLLECTION>");
            std::process::exit(2);
        }
    }
}
