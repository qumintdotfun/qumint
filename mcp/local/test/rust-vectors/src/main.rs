use std::io::Read;
use solana_keypair::Keypair;
use solana_signer::Signer;
use solana_pubkey::Pubkey;
use solana_instruction::{Instruction, AccountMeta};
use solana_hash::Hash;
use solana_transaction::Transaction;
use std::str::FromStr;
fn main() {
    let mut s = String::new(); std::io::stdin().read_to_string(&mut s).unwrap();
    let v: serde_json::Value = serde_json::from_str(&s).unwrap();
    let mut out = serde_json::Map::new();
    // PDAs
    let mut pdas = vec![];
    for p in v["pdas"].as_array().unwrap() {
        let seeds: Vec<Vec<u8>> = p["seeds"].as_array().unwrap().iter().map(|x| hex::decode(x.as_str().unwrap()).unwrap()).collect();
        let refs: Vec<&[u8]> = seeds.iter().map(|x| x.as_slice()).collect();
        let pid = Pubkey::from_str(p["program"].as_str().unwrap()).unwrap();
        let (a, b) = Pubkey::find_program_address(&refs, &pid);
        pdas.push(serde_json::json!([a.to_string(), b]));
    }
    out.insert("pdas".into(), pdas.into());
    let mut txs = vec![];
    for t in v["txs"].as_array().unwrap() {
        let kps: Vec<Keypair> = t["signerSeeds"].as_array().unwrap().iter().map(|x| { let b = hex::decode(x.as_str().unwrap()).unwrap(); let mut a=[0u8;32]; a.copy_from_slice(&b); Keypair::new_from_array(a) }).collect();
        let ixs: Vec<Instruction> = t["ixs"].as_array().unwrap().iter().map(|i| Instruction {
            program_id: Pubkey::from_str(i["programId"].as_str().unwrap()).unwrap(),
            accounts: i["keys"].as_array().unwrap().iter().map(|k| AccountMeta { pubkey: Pubkey::from_str(k[0].as_str().unwrap()).unwrap(), is_signer: k[1].as_bool().unwrap(), is_writable: k[2].as_bool().unwrap() }).collect(),
            data: hex::decode(i["data"].as_str().unwrap()).unwrap(),
        }).collect();
        let bh = Hash::from_str(t["blockhash"].as_str().unwrap()).unwrap();
        let refs: Vec<&Keypair> = kps.iter().collect();
        let tx = Transaction::new_signed_with_payer(&ixs, Some(&kps[0].pubkey()), &refs, bh);
        tx.verify().expect("verify");
        txs.push(serde_json::Value::String(hex::encode(bincode::serialize(&tx).unwrap())));
    }
    out.insert("txs".into(), txs.into());
    println!("{}", serde_json::Value::Object(out));
}
