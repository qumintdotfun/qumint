//! # Wintermint: sealed NFTs on Solana (EXPERIMENTAL, UNAUDITED)
//!
//! Every NFT is a Metaplex Core asset that is permanently frozen. Its
//! PermanentFreezeDelegate and PermanentTransferDelegate both belong to this
//! program's `authority` PDA, so the owner's normal wallet key cannot move or
//! burn it. Only a valid signature from the asset's current **seal** (a
//! one-time Winternitz key) can, and every action installs the next seal.
//!
//! Two steps per action, because one Solana transaction can't hold both:
//! 1. `stage_intent`: post the seal-signed action. The program verifies the
//!    849-byte signature here and remembers only the (small) approved action.
//! 2. `execute_intent`: apply the approved action. Anyone may send it.

use anchor_lang::prelude::*;
use mpl_core::instructions::{
    CreateCollectionV2CpiBuilder, CreateV2CpiBuilder, TransferV1CpiBuilder,
    UpdateCollectionV1CpiBuilder, UpdateV1CpiBuilder,
};
use mpl_core::types::{
    PermanentFreezeDelegate, PermanentTransferDelegate, Plugin, PluginAuthority,
    PluginAuthorityPair,
};
use wm_msg::{Action, SealMessage, SEAL_LEN};

pub mod rules;
use rules::*;
pub mod token_rules;
pub mod token;
use token::*;
use token_rules::{WaiverTier, WAIVER_TIERS};

// Placeholder. On your computer, `anchor keys sync` replaces it with your program's real address.
declare_id!("A4qiiHiNFffqmD4bJxNVKNrPnUkARqVoE1jG4RGEuLoZ");

pub const PLATFORM_SEED: &[u8] = b"platform";
pub const AUTHORITY_SEED: &[u8] = b"authority";
pub const LAUNCH_SEED: &[u8] = b"launch";
pub const SEAL_SEED: &[u8] = b"seal";
pub const INTENT_SEED: &[u8] = b"intent";
pub const REVEAL_SEED: &[u8] = b"reveal";
/// The reveal shuffle uses the hash of a block this many slots after the reveal.
pub const REVEAL_DELAY_SLOTS: u64 = 8;
pub const SLOT_HASHES_ID: Pubkey = pubkey!("SysvarS1otHashes111111111111111111111111111");

pub const POOL_SEED: &[u8] = b"pool";
pub const MAX_NAME_LEN: usize = 32;
pub const MAX_URI_LEN: usize = 200;

#[program]
pub mod wintermint {
    use super::*;

    /// One-time setup: who runs the platform, where its income goes, and the fees.
    /// Only the program's upgrade authority (the deployer) can call it, so nobody
    /// can front-run the setup after the deploy. `admin` can be a different key,
    /// e.g. the Squads multisig vault.
    pub fn init_platform(ctx: Context<InitPlatform>, params: PlatformParams, admin: Pubkey) -> Result<()> {
        params.check()?;
        let p = &mut ctx.accounts.platform;
        p.admin = admin;
        p.buyback = ctx.accounts.buyback.key();
        p.treasury = ctx.accounts.treasury.key();
        p.bump = ctx.bumps.platform;
        p.authority_bump = ctx.bumps.authority;
        p.set(&params);
        emit!(PlatformSet { admin, buyback: p.buyback, treasury: p.treasury, params });
        Ok(())
    }

    /// The admin (the multisig) changes the fees, the split or the wallets, or hands
    /// the admin role to a new key. Every number stays under its hard cap.
    pub fn update_platform(ctx: Context<UpdatePlatform>, params: PlatformParams, new_admin: Pubkey) -> Result<()> {
        params.check()?;
        let p = &mut ctx.accounts.platform;
        p.admin = new_admin;
        p.buyback = ctx.accounts.buyback.key();
        p.treasury = ctx.accounts.treasury.key();
        p.set(&params);
        emit!(PlatformSet { admin: new_admin, buyback: p.buyback, treasury: p.treasury, params });
        Ok(())
    }

    /// Pay an NFT's unclaimed holder rewards to its current owner. Anyone can send
    /// it; the SOL always goes to the owner recorded in the Core asset.
    pub fn claim_rewards(ctx: Context<ClaimRewards>) -> Result<()> {
        let owner = core_asset_owner(&ctx.accounts.asset.try_borrow_data()?).ok_or(WmError::NotCoreAsset)?;
        require!(ctx.accounts.owner.key().to_bytes() == owner, WmError::WrongRecipient);
        let paid = settle_rewards(&ctx.accounts.launch, &mut ctx.accounts.seal, &ctx.accounts.owner.to_account_info())?;
        require!(paid > 0, WmError::NothingToClaim);
        Ok(())
    }

    /// The admin picks which collection's holders receive the platform's rewards share.
    /// The platform's `buyback` address should be this pool PDA: fees that arrived
    /// before the pool existed are kept (the account is created around them).
    pub fn set_rewards_pool(ctx: Context<SetRewardsPool>) -> Result<()> {
        let pool = &mut ctx.accounts.pool;
        pool.launch = ctx.accounts.launch.key();
        pool.bump = ctx.bumps.pool;
        emit!(RewardsPoolSet { launch: pool.launch });
        Ok(())
    }

    /// Anyone can move what the pool collected into its collection's holder rewards,
    /// shared evenly per minted NFT; each NFT then claims its part like any holder reward.
    pub fn distribute_pool(ctx: Context<DistributePool>) -> Result<()> {
        let minted = ctx.accounts.launch.minted;
        require!(minted > 0, WmError::NothingToClaim);
        // The pool is shared evenly per minted NFT, so it only pays out once the collection has
        // finished minting (sold out, or closed by its reveal). Paying earlier would hand everything
        // collected so far to the first few minters.
        require!(minted == ctx.accounts.launch.max_supply, WmError::StillMinting);
        let pool_info = ctx.accounts.pool.to_account_info();
        let keep = Rent::get()?.minimum_balance(pool_info.data_len());
        let amount = pool_info.lamports().saturating_sub(keep);
        require!(amount > 0, WmError::NothingToClaim);
        let launch_info = ctx.accounts.launch.to_account_info();
        **pool_info.try_borrow_mut_lamports()? = keep;
        **launch_info.try_borrow_mut_lamports()? = launch_info.lamports().checked_add(amount).ok_or(WmError::Math)?;
        ctx.accounts.pool.distributed = ctx.accounts.pool.distributed.checked_add(amount).ok_or(WmError::Math)?;
        let l = &mut ctx.accounts.launch;
        l.reward_per_nft = reward_index_add(l.reward_per_nft, amount, minted);
        emit!(PoolDistributed { launch: l.key(), amount, minted });
        Ok(())
    }

    /// A creator opens a launch: makes a Core collection owned by the program.
    pub fn create_launch(
        ctx: Context<CreateLaunch>,
        name: String,
        uri: String,
        price_lamports: u64,
        max_supply: u32,
        royalty_bps: u16,
        holder_share_bps: u16,
    ) -> Result<()> {
        require!(name.len() <= MAX_NAME_LEN - 8, WmError::NameTooLong); // room for " #123456"
        require!(uri.len() <= MAX_URI_LEN, WmError::UriTooLong);
        require!(royalty_bps <= MAX_ROYALTY_BPS, WmError::RoyaltyTooHigh);
        require!(royalty_bps >= ctx.accounts.platform.min_trade_fee_bps, WmError::RoyaltyTooLow);
        require!(holder_share_bps as u64 <= BPS, WmError::BadAction);
        require!(max_supply > 0, WmError::SoldOut);

        let a = &ctx.accounts;
        CreateCollectionV2CpiBuilder::new(&a.mpl_core.to_account_info())
            .collection(&a.collection.to_account_info())
            .update_authority(Some(&a.authority.to_account_info()))
            .payer(&a.creator.to_account_info())
            .system_program(&a.system_program.to_account_info())
            .name(name.clone())
            .uri(collection_uri(&uri))
            .invoke()?;

        let l = &mut ctx.accounts.launch;
        l.creator = ctx.accounts.creator.key();
        l.collection = ctx.accounts.collection.key();
        l.price_lamports = price_lamports;
        l.max_supply = max_supply;
        l.minted = 0;
        l.royalty_bps = royalty_bps;
        l.holder_share_bps = holder_share_bps;
        l.reward_per_nft = 0;
        l.start_ts = 0;
        l.max_per_wallet = 0;
        l.name = name;
        l.uri = uri;
        l.bump = ctx.bumps.launch;
        Ok(())
    }

    /// The creator sets when minting opens and how many one wallet may mint.
    /// Setting a future start while minting pauses it until then.
    pub fn set_mint_rules(ctx: Context<SetMintRules>, start_ts: i64, max_per_wallet: u16) -> Result<()> {
        let l = &mut ctx.accounts.launch;
        require!(l.minted < l.max_supply, WmError::SoldOut);
        require!(start_ts >= 0, WmError::BadAction);
        l.start_ts = start_ts;
        l.max_per_wallet = max_per_wallet;
        emit!(MintRulesSet { launch: l.key(), start_ts, max_per_wallet });
        Ok(())
    }

    /// The creator lowers the public mint price while the collection is still minting.
    /// Every change is logged as an event.
    pub fn set_price(ctx: Context<SetMintRules>, price_lamports: u64) -> Result<()> {
        let l = &mut ctx.accounts.launch;
        require!(l.minted < l.max_supply, WmError::SoldOut);
        // Lower-only: mint_sealed carries no "at most this price" argument, so a raise could land
        // between a minter signing and their mint confirming and charge them the higher price.
        require!(price_lamports < l.price_lamports, WmError::PriceUnchanged);
        let old_price = l.price_lamports;
        l.price_lamports = price_lamports;
        emit!(PriceChanged { launch: l.key(), old_price, new_price: price_lamports });
        Ok(())
    }

    /// Mint a sealed NFT. The minter brings their first seal: `seal_key(asset, 0)`.
    pub fn mint_sealed(ctx: Context<MintSealed>, initial_seal: [u8; SEAL_LEN]) -> Result<()> {
        require_top_level()?;
        let launch = &ctx.accounts.launch;
        require!(launch.minted < launch.max_supply, WmError::SoldOut);
        require!(Clock::get()?.unix_timestamp >= launch.start_ts, WmError::MintNotOpen);
        if launch.max_per_wallet > 0 {
            count_wallet_mint(
                WALLET_SEED,
                &ctx.accounts.launch.key(),
                launch.max_per_wallet,
                &ctx.accounts.minter.to_account_info(),
                &ctx.accounts.wallet_mints,
                ctx.bumps.wallet_mints,
                &ctx.accounts.system_program,
            )?;
        }
        let price = ctx.accounts.launch.price_lamports;
        let seal_bump = ctx.bumps.seal;
        let base_bps = ctx.accounts.platform.fee_bps;
        let fee_bps = fee_for(base_bps, &ctx.accounts.minter.key(), ctx.remaining_accounts)?;
        do_mint(ctx.accounts, seal_bump, price, base_bps, fee_bps, initial_seal)
    }

    /// The creator sets up (or changes) the allowlist: a Merkle root of
    /// (wallet, allowance) pairs, when the allowlist window opens, and its price.
    /// The window closes when public minting opens (`launch.start_ts`).
    /// An all-zero root turns the allowlist off. `list_uri` points to the public list
    /// (JSON) so wallets can build their proofs; the root is what the program trusts.
    pub fn set_allowlist(ctx: Context<SetAllowlist>, root: [u8; 32], start_ts: i64, price_lamports: u64, list_uri: String) -> Result<()> {
        let l = &ctx.accounts.launch;
        require!(list_uri.len() <= MAX_URI_LEN, WmError::UriTooLong);
        require!(l.minted < l.max_supply, WmError::SoldOut);
        require!(start_ts >= 0, WmError::BadAction);
        let a = &mut ctx.accounts.allowlist;
        a.launch = l.key();
        a.root = root;
        a.start_ts = start_ts;
        a.price_lamports = price_lamports;
        a.list_uri = list_uri;
        a.bump = ctx.bumps.allowlist;
        emit!(AllowlistSet { launch: a.launch, root, start_ts, price_lamports });
        Ok(())
    }

    /// Mint during the allowlist window. The wallet proves it is on the list with
    /// `allowance` mints; allowlist mints are counted apart from public ones.
    pub fn mint_allowlist(ctx: Context<MintAllowlist>, initial_seal: [u8; SEAL_LEN], allowance: u16, proof: Vec<[u8; 32]>) -> Result<()> {
        require_top_level()?;
        require!(proof.len() <= MAX_PROOF_LEN, WmError::NotOnAllowlist);
        let al = &ctx.accounts.allowlist;
        let launch = &ctx.accounts.m.launch;
        require!(launch.minted < launch.max_supply, WmError::SoldOut);
        let now = Clock::get()?.unix_timestamp;
        require!(al.root != [0u8; 32] && now >= al.start_ts && now < launch.start_ts, WmError::AllowlistClosed);
        let minter = ctx.accounts.m.minter.key();
        require!(
            allowance > 0 && merkle_verify(&al.root, &allowlist_leaf(&minter.to_bytes(), allowance), &proof),
            WmError::NotOnAllowlist
        );
        count_wallet_mint(
            ALLOWLIST_MINTS_SEED,
            &launch.key(),
            allowance,
            &ctx.accounts.m.minter.to_account_info(),
            &ctx.accounts.allowlist_mints,
            ctx.bumps.allowlist_mints,
            &ctx.accounts.m.system_program,
        )?;
        let price = ctx.accounts.allowlist.price_lamports;
        let seal_bump = ctx.bumps.m.seal;
        let base_bps = ctx.accounts.m.platform.fee_bps;
        let fee_bps = fee_for(base_bps, &minter, ctx.remaining_accounts)?;
        do_mint(&mut ctx.accounts.m, seal_bump, price, base_bps, fee_bps, initial_seal)
    }

    // ---------- QUMINT (see token.rs) ----------

    /// Admin: set the QUMINT mint (once; locked after) and the fee waiver tiers.
    pub fn set_token_config(ctx: Context<SetTokenConfig>, tiers: [WaiverTier; WAIVER_TIERS]) -> Result<()> {
        token::set_token_config(ctx, tiers)
    }
    /// Open a Seal Vault guarded by `initial_seal` = seal_key(vault, 0).
    pub fn vault_open(ctx: Context<VaultOpen>, id: [u8; 32], initial_seal: [u8; SEAL_LEN]) -> Result<()> {
        token::vault_open(ctx, id, initial_seal)
    }
    pub fn vault_deposit(ctx: Context<VaultDeposit>, amount: u64) -> Result<()> {
        token::vault_deposit(ctx, amount)
    }
    pub fn vault_stage(ctx: Context<VaultStage>, nonce: u64, action: VaultSealAction, signature: Vec<u8>) -> Result<()> {
        token::vault_stage(ctx, nonce, action, signature)
    }
    pub fn vault_execute(ctx: Context<VaultExecute>) -> Result<()> {
        token::vault_execute(ctx)
    }
    pub fn vault_close_intent(ctx: Context<VaultCloseIntent>) -> Result<()> {
        token::vault_close_intent(ctx)
    }
    /// Admin: open a QUMINT rewards pool for a collection (Quantum Quackers).
    pub fn token_rewards_open(ctx: Context<TokenRewardsOpen>) -> Result<()> {
        token::token_rewards_open(ctx)
    }
    pub fn token_rewards_deposit(ctx: Context<TokenRewardsDeposit>, amount: u64) -> Result<()> {
        token::token_rewards_deposit(ctx, amount)
    }
    pub fn token_rewards_claim(ctx: Context<TokenRewardsClaim>) -> Result<()> {
        token::token_rewards_claim(ctx)
    }

    /// Step 1: post a seal-signed action. The signature is checked here.
    pub fn stage_intent(
        ctx: Context<StageIntent>,
        nonce: u64,
        action: SealAction,
        signature: Vec<u8>,
    ) -> Result<()> {
        let seal = &ctx.accounts.seal;
        require!(nonce == seal.nonce, WmError::StaleNonce);
        let action: Action = action.into();
        require!(
            action_is_sane(&seal.current_seal, &action),
            WmError::BadAction
        );
        let msg = SealMessage {
            program_id: crate::ID.to_bytes(),
            asset: seal.asset.to_bytes(),
            nonce,
            action,
        };
        require!(
            seal_signed(&seal.current_seal, &msg, &signature),
            WmError::BadSignature
        );

        let i = &mut ctx.accounts.intent;
        i.payer = ctx.accounts.payer.key();
        i.seal = ctx.accounts.seal.key();
        i.nonce = nonce;
        i.action = action.into();
        i.bump = ctx.bumps.intent;
        Ok(())
    }

    /// Step 2: apply an approved action. Anyone may send this; the seal already decided.
    pub fn execute_intent(ctx: Context<ExecuteIntent>) -> Result<()> {
        let intent = &ctx.accounts.intent;
        require!(intent.nonce == ctx.accounts.seal.nonce, WmError::StaleNonce);
        let owner = Pubkey::new_from_array(
            core_asset_owner(&ctx.accounts.asset.try_borrow_data()?)
                .ok_or(WmError::NotCoreAsset)?,
        );
        let action: Action = intent.action.into();
        let nonce = intent.nonce;
        let asset = ctx.accounts.seal.asset;

        match action {
            Action::Transfer {
                new_owner,
                next_seal,
            } => {
                let new_owner = Pubkey::new_from_array(new_owner);
                require_keys_eq!(
                    ctx.accounts.new_owner.key(),
                    new_owner,
                    WmError::WrongRecipient
                );
                if new_owner != owner {
                    // The old owner collects the NFT's holder rewards before it leaves.
                    require_keys_eq!(ctx.accounts.owner.key(), owner, WmError::WrongRecipient);
                    core_transfer(
                        &ctx.accounts.mpl_core,
                        &ctx.accounts.asset,
                        &ctx.accounts.collection,
                        &ctx.accounts.executor.to_account_info(),
                        &ctx.accounts.authority,
                        &ctx.accounts.new_owner,
                        &ctx.accounts.system_program,
                        ctx.accounts.platform.authority_bump,
                    )?;
                    // Pay the rewards only AFTER the Core call. Moving SOL by hand before a call
                    // into another program that includes the receiver (the owner is usually also
                    // the executor who pays for the call) makes the runtime reject the whole
                    // transaction as "unbalanced".
                    let owner_info = ctx.accounts.owner.to_account_info();
                    settle_rewards(&ctx.accounts.launch, &mut ctx.accounts.seal, &owner_info)?;
                }
                // Transfer to self (cancel a listing) skips the Core call: nothing moves.
                let s = &mut ctx.accounts.seal;
                s.current_seal = next_seal;
                s.nonce = nonce + 1;
                clear_listing(s);
                emit!(SealInstalled {
                    asset,
                    nonce: nonce + 1,
                    seal: next_seal,
                    owner: new_owner
                });
            }
            Action::List {
                price_lamports,
                fallback_seal,
            } => {
                let s = &mut ctx.accounts.seal;
                s.current_seal = fallback_seal;
                s.nonce = nonce + 1;
                s.listed = true;
                s.price_lamports = price_lamports;
                s.seller = owner;
                emit!(Listed {
                    asset,
                    nonce: nonce + 1,
                    price_lamports,
                    seller: owner
                });
            }
        }
        Ok(())
    }

    /// Buy a listed NFT. The buyer brings their own next seal: `seal_key(asset, n+2)`
    /// from the buyer's seed, where the seller listed at nonce n.
    pub fn buy(
        ctx: Context<Buy>,
        expected_nonce: u64,
        max_price: u64,
        buyer_seal: [u8; SEAL_LEN],
    ) -> Result<()> {
        let seal = &ctx.accounts.seal;
        require!(seal.listed, WmError::NotListed);
        require!(seal.nonce == expected_nonce, WmError::StaleNonce);
        require!(seal.price_lamports <= max_price, WmError::PriceChanged);
        require!(buyer_seal != seal.current_seal, WmError::BadAction);
        require_keys_neq!(
            ctx.accounts.buyer.key(),
            seal.seller,
            WmError::WrongRecipient
        );
        let owner = core_asset_owner(&ctx.accounts.asset.try_borrow_data()?)
            .ok_or(WmError::NotCoreAsset)?;
        require!(owner == seal.seller.to_bytes(), WmError::WrongRecipient);

        // The seller pays the platform fee, so the seller's vault can lower it.
        let sale_fee_bps = fee_for(ctx.accounts.platform.sale_fee_bps, &seal.seller, ctx.remaining_accounts)?;
        let split = split_trade(
            seal.price_lamports,
            ctx.accounts.launch.royalty_bps,
            sale_fee_bps,
            ctx.accounts.launch.holder_share_bps,
        )
        .ok_or(WmError::Math)?;
        let a = &ctx.accounts;
        let buyer = a.buyer.to_account_info();
        // Plain system transfers: paying the same account twice (creator == seller) is fine.
        pay_fee(&buyer, &a.buyback, &a.treasury, &a.system_program, split.platform, a.platform.treasury_share_bps)?;
        pay(&buyer, &a.creator, &a.system_program, split.creator)?;
        pay(&buyer, &a.seller, &a.system_program, split.seller)?;
        // The holders' part waits in the launch account until each NFT claims it.
        if split.holders > 0 {
            pay_info(&buyer, &a.launch.to_account_info(), &a.system_program, split.holders)?;
        }
        let minted = ctx.accounts.launch.minted;
        let l = &mut ctx.accounts.launch;
        l.reward_per_nft = reward_index_add(l.reward_per_nft, split.holders, minted);
        // The seller collects this NFT's rewards so far (including its share of this sale).
        let seller_info = ctx.accounts.seller.to_account_info();
        settle_rewards(&ctx.accounts.launch, &mut ctx.accounts.seal, &seller_info)?;
        let a = &ctx.accounts;
        let buyer = a.buyer.to_account_info();

        core_transfer(
            &a.mpl_core,
            &a.asset,
            &a.collection,
            &buyer,
            &a.authority,
            &buyer,
            &a.system_program,
            a.platform.authority_bump,
        )?;

        let asset = ctx.accounts.seal.asset;
        let buyer_key = ctx.accounts.buyer.key();
        let s = &mut ctx.accounts.seal;
        s.current_seal = buyer_seal;
        s.nonce = expected_nonce + 1;
        clear_listing(s);
        emit!(SealInstalled {
            asset,
            nonce: expected_nonce + 1,
            seal: buyer_seal,
            owner: buyer_key
        });
        Ok(())
    }

    /// Return a stale intent's rent (its seal has already moved on). Anyone may
    /// send this; the rent always goes back to whoever posted the intent.
    pub fn close_intent(ctx: Context<CloseIntent>) -> Result<()> {
        // Only stale intents can be closed. A live one holds a published seal signature: closing it
        // would let a client that can't see it sign a different action with the same one-time key.
        // The poster finishes it instead (a listing is then cancelled with the next seal).
        let stale = ctx.accounts.intent.nonce < ctx.accounts.seal.nonce;
        require!(stale, WmError::NotAllowed);
        Ok(())
    }

    // ---------- hidden reveal ----------

    /// Before the first mint, the creator locks in a provenance hash of the hidden
    /// art (sha256 over the sha256 of 1.json, 2.json, ... in order, as hex). The
    /// launch's own link is the placeholder every NFT shows until the reveal.
    pub fn commit_reveal(ctx: Context<CommitReveal>, provenance: [u8; 32]) -> Result<()> {
        let l = &ctx.accounts.launch;
        require!(l.minted == 0, WmError::NotAllowed);
        require!(!l.uri.ends_with('/'), WmError::NotAllowed);
        let r = &mut ctx.accounts.reveal;
        r.launch = l.key();
        r.provenance = provenance;
        r.revealed = false;
        r.files = l.max_supply;
        r.offset = 0;
        r.bump = ctx.bumps.reveal;
        r.target_slot = 0;
        Ok(())
    }

    /// Reveal, step 1 (creator): publish the folder link and end minting. The
    /// shuffle isn't decided yet: it will come from the hash of a Solana block a
    /// few slots in the future, which nobody knows at this point.
    pub fn reveal(ctx: Context<Reveal>, base_uri: String) -> Result<()> {
        require!(base_uri.ends_with('/'), WmError::BadAction);
        require!(base_uri.len() <= MAX_URI_LEN - 16, WmError::UriTooLong);
        let r = &mut ctx.accounts.reveal;
        require!(!r.revealed && r.target_slot == 0, WmError::NotAllowed);
        r.target_slot = Clock::get()?.slot + REVEAL_DELAY_SLOTS;
        let l = &mut ctx.accounts.launch;
        l.max_supply = l.minted; // minting ends at the reveal
        l.uri = base_uri.clone();

        let signer: &[&[&[u8]]] = &[&[AUTHORITY_SEED, &[ctx.accounts.platform.authority_bump]]];
        UpdateCollectionV1CpiBuilder::new(&ctx.accounts.mpl_core.to_account_info())
            .collection(&ctx.accounts.collection.to_account_info())
            .payer(&ctx.accounts.creator.to_account_info())
            .authority(Some(&ctx.accounts.authority.to_account_info()))
            .system_program(&ctx.accounts.system_program.to_account_info())
            .new_uri(collection_uri(&base_uri))
            .invoke_signed(signer)?;
        Ok(())
    }

    /// Reveal, step 2 (anyone): once the target slot has passed, read the hash of
    /// the first block at or after it from the SlotHashes sysvar and fix the
    /// shuffle. If nobody calls this within ~512 slots (~3 minutes) the hash is no
    /// longer available and a fixed fallback is used, so waiting can't be used to
    /// shop for a better result.
    pub fn finalize_reveal(ctx: Context<FinalizeReveal>) -> Result<()> {
        let r = &mut ctx.accounts.reveal;
        require!(!r.revealed && r.target_slot != 0, WmError::NotAllowed);
        require!(Clock::get()?.slot > r.target_slot, WmError::TooEarly);
        let data = ctx.accounts.slot_hashes.try_borrow_data()?;
        // The list holds finished blocks only. If its newest block is still older than the target
        // (the target slot was skipped and no later block is recorded yet), the real hash is one
        // block away: wait for it instead of falling back to the fixed "late" value.
        require!(newest_slot(&data).map_or(false, |s| s >= r.target_slot), WmError::TooEarly);
        let hash = block_hash_at_or_after(&data, r.target_slot);
        drop(data);
        r.offset = reveal_offset(&r.provenance, r.target_slot, hash.as_ref(), r.files);
        r.revealed = true;
        Ok(())
    }

    /// After the reveal, anyone can point an NFT at its real file.
    pub fn reveal_asset(ctx: Context<RevealAsset>) -> Result<()> {
        let r = &ctx.accounts.reveal;
        require!(r.revealed, WmError::NotAllowed);
        let data = ctx.accounts.asset.try_borrow_data()?;
        let base = mpl_core::accounts::BaseAssetV1::from_bytes(&data).map_err(|_| WmError::NotCoreAsset)?;
        drop(data);
        let number = number_from_name(&base.name).ok_or(WmError::BadAction)?;
        require!(number >= 1 && number <= r.files, WmError::BadAction);
        let file = revealed_file(number, r.offset, r.files);
        let uri = format!("{}{}.json", ctx.accounts.launch.uri, file);
        require!(base.uri != uri, WmError::NotAllowed);

        let signer: &[&[&[u8]]] = &[&[AUTHORITY_SEED, &[ctx.accounts.platform.authority_bump]]];
        UpdateV1CpiBuilder::new(&ctx.accounts.mpl_core.to_account_info())
            .asset(&ctx.accounts.asset.to_account_info())
            .collection(Some(&ctx.accounts.collection.to_account_info()))
            .payer(&ctx.accounts.payer.to_account_info())
            .authority(Some(&ctx.accounts.authority.to_account_info()))
            .system_program(&ctx.accounts.system_program.to_account_info())
            .new_uri(uri)
            .invoke_signed(signer)?;
        Ok(())
    }
}

// ---------- helpers ----------

fn pay<'info>(
    from: &AccountInfo<'info>,
    to: &UncheckedAccount<'info>,
    sys: &Program<'info, System>,
    lamports: u64,
) -> Result<()> {
    if lamports == 0 {
        return Ok(());
    }
    anchor_lang::system_program::transfer(
        CpiContext::new(
            sys.key(),
            anchor_lang::system_program::Transfer {
                from: from.clone(),
                to: to.to_account_info(),
            },
        ),
        lamports,
    )
}

fn pay_info<'info>(
    from: &AccountInfo<'info>,
    to: &AccountInfo<'info>,
    sys: &Program<'info, System>,
    lamports: u64,
) -> Result<()> {
    anchor_lang::system_program::transfer(
        CpiContext::new(sys.key(), anchor_lang::system_program::Transfer { from: from.clone(), to: to.clone() }),
        lamports,
    )
}

/// Pay an NFT's unclaimed holder rewards out of the launch account to `to`.
/// If `to` is an empty account and the amount is below Solana's rent minimum,
/// nothing is paid and the rewards stay with the NFT (they roll over).
fn settle_rewards<'info>(
    launch: &Account<'info, Launch>,
    seal: &mut Account<'info, SealState>,
    to: &AccountInfo<'info>,
) -> Result<u64> {
    let index = launch.reward_per_nft;
    let pending = pending_reward(index, seal.reward_debt);
    if pending == 0 {
        seal.reward_debt = index;
        return Ok(0);
    }
    let rent = Rent::get()?;
    if to.lamports() == 0 && pending < rent.minimum_balance(0) {
        return Ok(0);
    }
    let from = launch.to_account_info();
    let floor = rent.minimum_balance(from.data_len());
    let left = from.lamports().checked_sub(pending).ok_or(WmError::Math)?;
    require!(left >= floor, WmError::Math);
    **from.try_borrow_mut_lamports()? = left;
    **to.try_borrow_mut_lamports()? = to.lamports().checked_add(pending).ok_or(WmError::Math)?;
    seal.reward_debt = index;
    Ok(pending)
}

/// Platform fee: `treasury_share_bps` of it goes to the treasury, the rest to the
/// QUMINT buyback-and-burn wallet. Both are plain system transfers.
fn pay_fee<'info>(
    from: &AccountInfo<'info>,
    buyback: &UncheckedAccount<'info>,
    treasury: &UncheckedAccount<'info>,
    sys: &Program<'info, System>,
    fee: u64,
    treasury_share_bps: u16,
) -> Result<()> {
    let (to_buyback, to_treasury) = split_fee(fee, treasury_share_bps).ok_or(WmError::Math)?;
    pay(from, buyback, sys, to_buyback)?;
    pay(from, treasury, sys, to_treasury)
}

#[allow(clippy::too_many_arguments)]
fn core_transfer<'info>(
    mpl_core: &UncheckedAccount<'info>,
    asset: &UncheckedAccount<'info>,
    collection: &UncheckedAccount<'info>,
    payer: &AccountInfo<'info>,
    authority: &UncheckedAccount<'info>,
    new_owner: &AccountInfo<'info>,
    sys: &Program<'info, System>,
    authority_bump: u8,
) -> Result<()> {
    let signer: &[&[&[u8]]] = &[&[AUTHORITY_SEED, &[authority_bump]]];
    TransferV1CpiBuilder::new(&mpl_core.to_account_info())
        .asset(&asset.to_account_info())
        .collection(Some(&collection.to_account_info()))
        .payer(payer)
        .authority(Some(&authority.to_account_info()))
        .new_owner(new_owner)
        .system_program(Some(&sys.to_account_info()))
        .invoke_signed(signer)?;
    Ok(())
}

/// Metadata links. A launch link ending in "/" is a folder of per-NFT files:
/// the collection uses "<folder>collection.json" and NFT #n uses "<folder><n>.json".
/// Any other link is shared by the collection and every NFT (an edition).
pub fn collection_uri(base: &str) -> String {
    if base.ends_with('/') { format!("{base}collection.json") } else { base.to_string() }
}
pub fn asset_uri(base: &str, number: u32) -> String {
    if base.ends_with('/') { format!("{base}{number}.json") } else { base.to_string() }
}

/// "Frost Relics #12" -> 12
pub fn number_from_name(name: &str) -> Option<u32> {
    name.rsplit_once(" #").and_then(|(_, n)| n.parse().ok())
}
/// NFT #n gets file ((n - 1 + offset) % files) + 1. One-to-one, so no two NFTs share a file.
pub fn revealed_file(number: u32, offset: u32, files: u32) -> u32 {
    ((number as u64 - 1 + offset as u64) % files.max(1) as u64) as u32 + 1
}

fn clear_listing(s: &mut SealState) {
    s.listed = false;
    s.price_lamports = 0;
    s.seller = Pubkey::default();
}

// ---------- state ----------

#[account]
#[derive(InitSpace)]
pub struct Platform {
    pub admin: Pubkey,
    /// QUMINT buyback-and-burn wallet.
    pub buyback: Pubkey,
    /// Platform fee on mints, in bps of the mint price.
    pub fee_bps: u16,
    pub authority_bump: u8,
    pub bump: u8,
    /// Receives `treasury_share_bps` of all platform income; `buyback` gets the rest.
    pub treasury: Pubkey,
    pub treasury_share_bps: u16,
    /// Platform fee on resales, in bps of the sale price (e.g. 150 = 1.5%). Separate from,
    /// and never taken out of, the creator's royalty.
    pub sale_fee_bps: u16,
    /// Lowest creator royalty a new collection may set (0 = royalties optional).
    pub min_trade_fee_bps: u16,
}

/// Present only for launches with a hidden reveal.
#[account]
#[derive(InitSpace)]
pub struct RevealConfig {
    pub launch: Pubkey,
    pub provenance: [u8; 32],
    pub revealed: bool,
    pub files: u32,
    pub offset: u32,
    pub bump: u8,
    /// 0 until the creator reveals; then the slot whose block hash sets the shuffle.
    pub target_slot: u64,
}

#[account]
#[derive(InitSpace)]
pub struct Launch {
    pub creator: Pubkey,
    pub collection: Pubkey,
    pub price_lamports: u64,
    pub max_supply: u32,
    pub minted: u32,
    pub royalty_bps: u16,
    #[max_len(MAX_NAME_LEN)]
    pub name: String,
    #[max_len(MAX_URI_LEN)]
    pub uri: String,
    pub bump: u8,
    /// Share of the creator's royalty that goes to holders. Fixed at launch,
    /// like royalty_bps: nobody can change a collection's NFT fees after it launches.
    pub holder_share_bps: u16,
    /// Holder rewards per NFT so far, in lamports x REWARD_SCALE. The SOL sits in this account.
    pub reward_per_nft: u128,
    /// Minting opens at this unix time (0 = right away).
    pub start_ts: i64,
    /// Most NFTs one wallet may mint from this launch (0 = no limit).
    pub max_per_wallet: u16,
}

/// A launch's allowlist. PDA ["allowlist", launch].
#[account]
#[derive(InitSpace)]
pub struct Allowlist {
    pub launch: Pubkey,
    /// Merkle root of leaves sha256(0x00 || wallet || allowance u16 LE); all zero = off.
    pub root: [u8; 32],
    /// The allowlist window opens at this unix time and closes when public minting opens.
    pub start_ts: i64,
    pub price_lamports: u64,
    pub bump: u8,
    /// Public list of wallets and allowances, so anyone can rebuild the tree and their proof.
    #[max_len(MAX_URI_LEN)]
    pub list_uri: String,
}

/// One per sealed NFT. `nonce` is also the "seals broken" count: 0 means Unbroken.
#[account]
#[derive(InitSpace)]
pub struct SealState {
    pub asset: Pubkey,
    pub collection: Pubkey,
    pub current_seal: [u8; SEAL_LEN],
    pub nonce: u64,
    pub listed: bool,
    pub price_lamports: u64,
    pub seller: Pubkey,
    pub bump: u8,
    /// `launch.reward_per_nft` when this NFT last collected its rewards.
    pub reward_debt: u128,
}

#[account]
#[derive(InitSpace)]
pub struct Intent {
    pub payer: Pubkey,
    pub seal: Pubkey,
    pub nonce: u64,
    pub action: SealAction,
    pub bump: u8,
}

/// The action as it travels in an instruction. Mirrors `wm_msg::Action` exactly.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq, InitSpace)]
pub enum SealAction {
    Transfer {
        new_owner: Pubkey,
        next_seal: [u8; SEAL_LEN],
    },
    List {
        price_lamports: u64,
        fallback_seal: [u8; SEAL_LEN],
    },
}

/// The platform's numbers, set at setup and changed only by the admin.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct PlatformParams {
    pub fee_bps: u16,
    pub treasury_share_bps: u16,
    pub sale_fee_bps: u16,
    pub min_trade_fee_bps: u16,
}
impl PlatformParams {
    fn check(&self) -> Result<()> {
        require!(self.fee_bps <= MAX_FEE_BPS, WmError::FeeTooHigh);
        require!(self.treasury_share_bps as u64 <= BPS, WmError::FeeTooHigh);
        require!(self.sale_fee_bps <= MAX_SALE_FEE_BPS, WmError::FeeTooHigh);
        require!(self.min_trade_fee_bps <= MAX_MIN_TRADE_FEE_BPS, WmError::FeeTooHigh);
        Ok(())
    }
}
impl Platform {
    fn set(&mut self, p: &PlatformParams) {
        self.fee_bps = p.fee_bps;
        self.treasury_share_bps = p.treasury_share_bps;
        self.sale_fee_bps = p.sale_fee_bps;
        self.min_trade_fee_bps = p.min_trade_fee_bps;
    }
}

impl From<SealAction> for Action {
    fn from(a: SealAction) -> Self {
        match a {
            SealAction::Transfer {
                new_owner,
                next_seal,
            } => Action::Transfer {
                new_owner: new_owner.to_bytes(),
                next_seal,
            },
            SealAction::List {
                price_lamports,
                fallback_seal,
            } => Action::List {
                price_lamports,
                fallback_seal,
            },
        }
    }
}
impl From<Action> for SealAction {
    fn from(a: Action) -> Self {
        match a {
            Action::Transfer {
                new_owner,
                next_seal,
            } => SealAction::Transfer {
                new_owner: Pubkey::new_from_array(new_owner),
                next_seal,
            },
            Action::List {
                price_lamports,
                fallback_seal,
            } => SealAction::List {
                price_lamports,
                fallback_seal,
            },
        }
    }
}

// ---------- events (for indexers and the seal-history art) ----------

#[event]
pub struct SealInstalled {
    pub asset: Pubkey,
    pub nonce: u64,
    pub seal: [u8; SEAL_LEN],
    pub owner: Pubkey,
}

#[event]
pub struct PlatformSet {
    pub admin: Pubkey,
    pub buyback: Pubkey,
    pub treasury: Pubkey,
    pub params: PlatformParams,
}

#[event]
pub struct RewardsPoolSet {
    pub launch: Pubkey,
}

#[event]
pub struct PoolDistributed {
    pub launch: Pubkey,
    pub amount: u64,
    pub minted: u32,
}

#[event]
pub struct Listed {
    pub asset: Pubkey,
    pub nonce: u64,
    pub price_lamports: u64,
    pub seller: Pubkey,
}

// ---------- accounts ----------

#[derive(Accounts)]
pub struct InitPlatform<'info> {
    /// Must be the program's upgrade authority.
    #[account(mut)]
    pub deployer: Signer<'info>,
    #[account(init, payer = deployer, space = 8 + Platform::INIT_SPACE, seeds = [PLATFORM_SEED], bump)]
    pub platform: Account<'info, Platform>,
    /// CHECK: only its address is used, to find the bump.
    #[account(seeds = [AUTHORITY_SEED], bump)]
    pub authority: UncheckedAccount<'info>,
    /// CHECK: any account can receive fees (buyback-and-burn wallet).
    pub buyback: UncheckedAccount<'info>,
    /// CHECK: any account can receive fees (dev wallet).
    pub treasury: UncheckedAccount<'info>,
    #[account(constraint = program.programdata_address()? == Some(program_data.key()) @ WmError::NotAllowed)]
    pub program: Program<'info, crate::program::Wintermint>,
    #[account(constraint = program_data.upgrade_authority_address == Some(deployer.key()) @ WmError::NotAllowed)]
    pub program_data: Account<'info, ProgramData>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UpdatePlatform<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [PLATFORM_SEED], bump = platform.bump, has_one = admin @ WmError::NotAllowed)]
    pub platform: Account<'info, Platform>,
    /// CHECK: any account can receive fees (buyback-and-burn wallet).
    pub buyback: UncheckedAccount<'info>,
    /// CHECK: any account can receive fees (dev wallet).
    pub treasury: UncheckedAccount<'info>,
}

/// Collects the platform's rewards share for one collection's holders.
#[account]
#[derive(InitSpace)]
pub struct RewardsPool {
    pub launch: Pubkey,
    pub bump: u8,
    /// All lamports ever moved from the pool to holders (public flywheel stat).
    pub distributed: u64,
}

#[derive(Accounts)]
pub struct SetRewardsPool<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(seeds = [PLATFORM_SEED], bump = platform.bump, has_one = admin @ WmError::NotAllowed)]
    pub platform: Account<'info, Platform>,
    #[account(init_if_needed, payer = admin, space = 8 + RewardsPool::INIT_SPACE, seeds = [POOL_SEED], bump)]
    pub pool: Account<'info, RewardsPool>,
    pub launch: Account<'info, Launch>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct DistributePool<'info> {
    #[account(mut, seeds = [POOL_SEED], bump = pool.bump)]
    pub pool: Account<'info, RewardsPool>,
    #[account(mut, address = pool.launch @ WmError::BadAction)]
    pub launch: Account<'info, Launch>,
}

#[derive(Accounts)]
pub struct CreateLaunch<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,
    #[account(seeds = [PLATFORM_SEED], bump = platform.bump)]
    pub platform: Account<'info, Platform>,
    /// A fresh keypair; becomes the Core collection.
    #[account(mut)]
    pub collection: Signer<'info>,
    #[account(init, payer = creator, space = 8 + Launch::INIT_SPACE, seeds = [LAUNCH_SEED, collection.key().as_ref()], bump)]
    pub launch: Account<'info, Launch>,
    /// CHECK: program PDA; becomes the collection's update authority.
    #[account(seeds = [AUTHORITY_SEED], bump = platform.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    /// CHECK: address checked.
    #[account(address = mpl_core::ID)]
    pub mpl_core: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct MintSealed<'info> {
    #[account(mut)]
    pub minter: Signer<'info>,
    #[account(seeds = [PLATFORM_SEED], bump = platform.bump)]
    pub platform: Account<'info, Platform>,
    #[account(mut, seeds = [LAUNCH_SEED, collection.key().as_ref()], bump = launch.bump)]
    pub launch: Account<'info, Launch>,
    /// CHECK: the launch's Core collection; Core validates it.
    #[account(mut, address = launch.collection)]
    pub collection: UncheckedAccount<'info>,
    /// A fresh keypair; becomes the Core asset.
    #[account(mut)]
    pub asset: Signer<'info>,
    #[account(init, payer = minter, space = 8 + SealState::INIT_SPACE, seeds = [SEAL_SEED, asset.key().as_ref()], bump)]
    pub seal: Account<'info, SealState>,
    /// CHECK: program PDA that holds both permanent delegates.
    #[account(seeds = [AUTHORITY_SEED], bump = platform.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    /// CHECK: receives the mint price.
    #[account(mut, address = launch.creator)]
    pub creator: UncheckedAccount<'info>,
    /// CHECK: receives the platform fee.
    #[account(mut, address = platform.buyback)]
    pub buyback: UncheckedAccount<'info>,
    /// CHECK: receives the treasury share of the platform fee.
    #[account(mut, address = platform.treasury)]
    pub treasury: UncheckedAccount<'info>,
    /// CHECK: per-wallet mint counter PDA ["wallet", launch, minter]; only used when the launch
    /// has a per-wallet limit, and then checked and created in `count_wallet_mint`.
    #[account(mut, seeds = [WALLET_SEED, launch.key().as_ref(), minter.key().as_ref()], bump)]
    pub wallet_mints: UncheckedAccount<'info>,
    /// CHECK: address checked.
    #[account(address = mpl_core::ID)]
    pub mpl_core: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct SetAllowlist<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,
    #[account(has_one = creator)]
    pub launch: Account<'info, Launch>,
    #[account(init_if_needed, payer = creator, space = 8 + Allowlist::INIT_SPACE, seeds = [ALLOWLIST_SEED, launch.key().as_ref()], bump)]
    pub allowlist: Account<'info, Allowlist>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct MintAllowlist<'info> {
    pub m: MintSealed<'info>,
    #[account(seeds = [ALLOWLIST_SEED, m.launch.key().as_ref()], bump = allowlist.bump)]
    pub allowlist: Account<'info, Allowlist>,
    /// CHECK: allowlist mint counter PDA ["almints", launch, minter]; checked and created in `count_wallet_mint`.
    #[account(mut, seeds = [ALLOWLIST_MINTS_SEED, m.launch.key().as_ref(), m.minter.key().as_ref()], bump)]
    pub allowlist_mints: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct SetMintRules<'info> {
    pub creator: Signer<'info>,
    #[account(mut, has_one = creator)]
    pub launch: Account<'info, Launch>,
}

/// Kept to four accounts so the 849-byte signature fits in one transaction.
#[derive(Accounts)]
pub struct StageIntent<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [SEAL_SEED, seal.asset.as_ref()], bump = seal.bump)]
    pub seal: Account<'info, SealState>,
    #[account(init, payer = payer, space = 8 + Intent::INIT_SPACE, seeds = [INTENT_SEED, seal.key().as_ref(), payer.key().as_ref()], bump)]
    pub intent: Account<'info, Intent>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ExecuteIntent<'info> {
    #[account(mut)]
    pub executor: Signer<'info>,
    #[account(seeds = [PLATFORM_SEED], bump = platform.bump)]
    pub platform: Account<'info, Platform>,
    #[account(mut, close = intent_payer, has_one = seal,
        seeds = [INTENT_SEED, seal.key().as_ref(), intent.payer.as_ref()], bump = intent.bump)]
    pub intent: Account<'info, Intent>,
    /// CHECK: gets the intent's rent back.
    #[account(mut, address = intent.payer)]
    pub intent_payer: UncheckedAccount<'info>,
    #[account(mut, seeds = [SEAL_SEED, seal.asset.as_ref()], bump = seal.bump)]
    pub seal: Account<'info, SealState>,
    /// CHECK: the sealed Core asset.
    #[account(mut, address = seal.asset, owner = mpl_core::ID)]
    pub asset: UncheckedAccount<'info>,
    /// CHECK: the asset's Core collection.
    #[account(mut, address = seal.collection)]
    pub collection: UncheckedAccount<'info>,
    /// CHECK: for Transfer it must be the signed new owner; for List pass any account (e.g. the asset).
    pub new_owner: UncheckedAccount<'info>,
    /// Holds the collection's holder rewards.
    #[account(mut, seeds = [LAUNCH_SEED, seal.collection.as_ref()], bump = launch.bump)]
    pub launch: Account<'info, Launch>,
    /// CHECK: the asset's current owner (checked in the handler); gets its unclaimed rewards on a transfer.
    #[account(mut)]
    pub owner: UncheckedAccount<'info>,
    /// CHECK: program PDA, the permanent transfer delegate.
    #[account(seeds = [AUTHORITY_SEED], bump = platform.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    /// CHECK: address checked.
    #[account(address = mpl_core::ID)]
    pub mpl_core: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Buy<'info> {
    #[account(mut)]
    pub buyer: Signer<'info>,
    #[account(seeds = [PLATFORM_SEED], bump = platform.bump)]
    pub platform: Account<'info, Platform>,
    #[account(mut, seeds = [LAUNCH_SEED, seal.collection.as_ref()], bump = launch.bump)]
    pub launch: Account<'info, Launch>,
    #[account(mut, seeds = [SEAL_SEED, seal.asset.as_ref()], bump = seal.bump)]
    pub seal: Account<'info, SealState>,
    /// CHECK: the sealed Core asset.
    #[account(mut, address = seal.asset, owner = mpl_core::ID)]
    pub asset: UncheckedAccount<'info>,
    /// CHECK: the asset's Core collection.
    #[account(mut, address = seal.collection)]
    pub collection: UncheckedAccount<'info>,
    /// CHECK: receives the sale. May be the same account as `creator`.
    #[account(mut, address = seal.seller)]
    pub seller: UncheckedAccount<'info>,
    /// CHECK: receives the royalty. May be the same account as `seller`.
    #[account(mut, address = launch.creator)]
    pub creator: UncheckedAccount<'info>,
    /// CHECK: receives the platform fee.
    #[account(mut, address = platform.buyback)]
    pub buyback: UncheckedAccount<'info>,
    /// CHECK: receives the dev share of the platform fee.
    #[account(mut, address = platform.treasury)]
    pub treasury: UncheckedAccount<'info>,
    /// CHECK: program PDA, the permanent transfer delegate.
    #[account(seeds = [AUTHORITY_SEED], bump = platform.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    /// CHECK: address checked.
    #[account(address = mpl_core::ID)]
    pub mpl_core: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct CommitReveal<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,
    #[account(has_one = creator)]
    pub launch: Account<'info, Launch>,
    #[account(init, payer = creator, space = 8 + RevealConfig::INIT_SPACE, seeds = [REVEAL_SEED, launch.key().as_ref()], bump)]
    pub reveal: Account<'info, RevealConfig>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Reveal<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,
    #[account(seeds = [PLATFORM_SEED], bump = platform.bump)]
    pub platform: Account<'info, Platform>,
    #[account(mut, has_one = creator, has_one = collection)]
    pub launch: Account<'info, Launch>,
    #[account(mut, seeds = [REVEAL_SEED, launch.key().as_ref()], bump = reveal.bump)]
    pub reveal: Account<'info, RevealConfig>,
    /// CHECK: the launch's Core collection.
    #[account(mut)]
    pub collection: UncheckedAccount<'info>,
    /// CHECK: program PDA, the collection's update authority.
    #[account(seeds = [AUTHORITY_SEED], bump = platform.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    /// CHECK: address checked.
    #[account(address = mpl_core::ID)]
    pub mpl_core: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ClaimRewards<'info> {
    pub payer: Signer<'info>,
    #[account(mut, seeds = [LAUNCH_SEED, seal.collection.as_ref()], bump = launch.bump)]
    pub launch: Account<'info, Launch>,
    #[account(mut, seeds = [SEAL_SEED, seal.asset.as_ref()], bump = seal.bump)]
    pub seal: Account<'info, SealState>,
    /// CHECK: the sealed Core asset; its owner gets the rewards.
    #[account(address = seal.asset, owner = mpl_core::ID)]
    pub asset: UncheckedAccount<'info>,
    /// CHECK: must be the asset's current owner (checked in the handler).
    #[account(mut)]
    pub owner: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct FinalizeReveal<'info> {
    pub payer: Signer<'info>,
    #[account(mut, seeds = [REVEAL_SEED, reveal.launch.as_ref()], bump = reveal.bump)]
    pub reveal: Account<'info, RevealConfig>,
    /// CHECK: address checked; read as raw bytes.
    #[account(address = SLOT_HASHES_ID)]
    pub slot_hashes: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct RevealAsset<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [PLATFORM_SEED], bump = platform.bump)]
    pub platform: Account<'info, Platform>,
    #[account(has_one = collection)]
    pub launch: Account<'info, Launch>,
    #[account(seeds = [REVEAL_SEED, launch.key().as_ref()], bump = reveal.bump)]
    pub reveal: Account<'info, RevealConfig>,
    #[account(seeds = [SEAL_SEED, seal.asset.as_ref()], bump = seal.bump, constraint = seal.collection == launch.collection @ WmError::NotAllowed)]
    pub seal: Account<'info, SealState>,
    /// CHECK: must be the sealed asset; owned by Core.
    #[account(mut, address = seal.asset, owner = mpl_core::ID)]
    pub asset: UncheckedAccount<'info>,
    /// CHECK: the launch's Core collection.
    #[account(mut)]
    pub collection: UncheckedAccount<'info>,
    /// CHECK: program PDA, update authority via the collection.
    #[account(seeds = [AUTHORITY_SEED], bump = platform.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    /// CHECK: address checked.
    #[account(address = mpl_core::ID)]
    pub mpl_core: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct CloseIntent<'info> {
    pub closer: Signer<'info>,
    #[account(mut, close = intent_payer, has_one = seal)]
    pub intent: Account<'info, Intent>,
    /// CHECK: gets the rent back.
    #[account(mut, address = intent.payer)]
    pub intent_payer: UncheckedAccount<'info>,
    pub seal: Account<'info, SealState>,
}


/// Only straight from a wallet's transaction: no other program can mint through us.
fn require_top_level() -> Result<()> {
    require!(
        anchor_lang::solana_program::instruction::get_stack_height()
            == anchor_lang::solana_program::instruction::TRANSACTION_LEVEL_STACK_HEIGHT,
        WmError::NoCpi
    );
    Ok(())
}

/// Pays the price (platform fee + creator), creates the frozen Core asset and its seal.
fn do_mint<'info>(a: &mut MintSealed<'info>, seal_bump: u8, price: u64, base_bps: u16, fee_bps: u16, initial_seal: [u8; SEAL_LEN]) -> Result<()> {
    let launch = &a.launch;
    let number = launch.minted + 1;
    // The creator always gets the price minus the normal platform fee. A minter whose vault
    // lowers the fee (`fee_bps` <= `base_bps`) pays that much less: the discount is the minter's.
    let (_, to_creator) = split_mint(price, base_bps).ok_or(WmError::Math)?;
    let (fee, _) = split_mint(price, fee_bps).ok_or(WmError::Math)?;

    pay_fee(
        &a.minter.to_account_info(),
        &a.buyback,
        &a.treasury,
        &a.system_program,
        fee,
        a.platform.treasury_share_bps,
    )?;
    pay(
        &a.minter.to_account_info(),
        &a.creator,
        &a.system_program,
        to_creator,
    )?;

    let pda = a.authority.key();
    let signer: &[&[&[u8]]] = &[&[AUTHORITY_SEED, &[a.platform.authority_bump]]];
    CreateV2CpiBuilder::new(&a.mpl_core.to_account_info())
        .asset(&a.asset.to_account_info())
        .collection(Some(&a.collection.to_account_info()))
        .authority(Some(&a.authority.to_account_info()))
        .payer(&a.minter.to_account_info())
        .owner(Some(&a.minter.to_account_info()))
        .system_program(&a.system_program.to_account_info())
        .name(format!("{} #{}", launch.name, number))
        .uri(asset_uri(&launch.uri, number))
        .plugins(vec![
            PluginAuthorityPair {
                plugin: Plugin::PermanentFreezeDelegate(PermanentFreezeDelegate {
                    frozen: true,
                }),
                authority: Some(PluginAuthority::Address { address: pda }),
            },
            PluginAuthorityPair {
                plugin: Plugin::PermanentTransferDelegate(PermanentTransferDelegate {}),
                authority: Some(PluginAuthority::Address { address: pda }),
            },
        ])
        .invoke_signed(signer)?;

    let collection = a.collection.key();
    let asset = a.asset.key();
    a.launch.minted = number;
    let s = &mut a.seal;
    s.asset = asset;
    s.collection = collection;
    s.current_seal = initial_seal;
    s.nonce = 0;
    s.listed = false;
    s.price_lamports = 0;
    s.seller = Pubkey::default();
    s.bump = seal_bump;
    s.reward_debt = a.launch.reward_per_nft; // new NFTs start with no past rewards
    emit!(SealInstalled {
        asset,
        nonce: 0,
        seal: initial_seal,
        owner: a.minter.key()
    });
    Ok(())
}

pub const WALLET_SEED: &[u8] = b"wallet";
pub const ALLOWLIST_SEED: &[u8] = b"allowlist";
pub const ALLOWLIST_MINTS_SEED: &[u8] = b"almints";

/// Counts one mint for this wallet and refuses past the launch's limit.
/// The counter is a 4-byte program-owned PDA, created on the wallet's first mint.
/// It copes with lamports sent to the address in advance (allocate + assign, not create).
fn count_wallet_mint<'info>(
    prefix: &[u8],
    launch: &Pubkey,
    limit: u16,
    minter: &AccountInfo<'info>,
    counter: &UncheckedAccount<'info>,
    bump: u8,
    system_program: &Program<'info, System>,
) -> Result<()> {
    use anchor_lang::system_program::{allocate, assign, transfer, Allocate, Assign, Transfer};
    let info = counter.to_account_info();
    if info.owner == &System::id() {
        let seeds: &[&[u8]] = &[prefix, launch.as_ref(), minter.key.as_ref(), &[bump]];
        let need = Rent::get()?.minimum_balance(4).saturating_sub(info.lamports());
        if need > 0 {
            transfer(
                CpiContext::new(system_program.key(), Transfer { from: minter.clone(), to: info.clone() }),
                need,
            )?;
        }
        allocate(
            CpiContext::new(system_program.key(), Allocate { account_to_allocate: info.clone() })
                .with_signer(&[seeds]),
            4,
        )?;
        assign(
            CpiContext::new(system_program.key(), Assign { account_to_assign: info.clone() })
                .with_signer(&[seeds]),
            &crate::ID,
        )?;
    }
    require!(info.owner == &crate::ID && info.data_len() == 4, WmError::BadAction);
    let mut data = info.try_borrow_mut_data()?;
    let count = u32::from_le_bytes(data[..4].try_into().unwrap());
    require!(count < limit as u32, WmError::WalletLimit);
    data[..4].copy_from_slice(&(count + 1).to_le_bytes());
    Ok(())
}

#[event]
pub struct AllowlistSet {
    pub launch: Pubkey,
    pub root: [u8; 32],
    pub start_ts: i64,
    pub price_lamports: u64,
}

#[event]
pub struct PriceChanged {
    pub launch: Pubkey,
    pub old_price: u64,
    pub new_price: u64,
}

#[event]
pub struct MintRulesSet {
    pub launch: Pubkey,
    pub start_ts: i64,
    pub max_per_wallet: u16,
}

#[error_code]
pub enum WmError {
    #[msg("Platform fee is above the 10% cap")]
    FeeTooHigh,
    #[msg("Royalty is above the 25% cap")]
    RoyaltyTooHigh,
    #[msg("Name is too long")]
    NameTooLong,
    #[msg("Metadata link is too long")]
    UriTooLong,
    #[msg("This launch is sold out")]
    SoldOut,
    #[msg("The seal has already moved on: wrong nonce")]
    StaleNonce,
    #[msg("The seal signature is not valid for this action")]
    BadSignature,
    #[msg("Malformed action")]
    BadAction,
    #[msg("Recipient does not match what the seal signed")]
    WrongRecipient,
    #[msg("Not a Metaplex Core asset")]
    NotCoreAsset,
    #[msg("This NFT is not listed")]
    NotListed,
    #[msg("The price is higher than you agreed to")]
    PriceChanged,
    #[msg("Not allowed")]
    NotAllowed,
    #[msg("Arithmetic overflow")]
    Math,
    #[msg("Too early: wait a few seconds and try again")]
    TooEarly,
    #[msg("Trading fee is below the platform minimum")]
    RoyaltyTooLow,
    #[msg("No rewards to claim yet")]
    NothingToClaim,
    #[msg("Minting has not opened yet")]
    MintNotOpen,
    #[msg("This wallet has reached the mint limit for this launch")]
    WalletLimit,
    #[msg("Mints must come straight from a wallet, not through another program")]
    NoCpi,
    #[msg("This wallet is not on the allowlist, or the proof is wrong")]
    NotOnAllowlist,
    #[msg("The allowlist window is not open")]
    AllowlistClosed,
    #[msg("This collection is still minting: its rewards pool pays out once minting has finished")]
    StillMinting,
    #[msg("The new price must be lower than the current price")]
    PriceUnchanged,
    #[msg("The QUMINT mint is already set and can never change")]
    MintLocked,
    #[msg("This vault is locked until its unlock time")]
    VaultLocked,
    #[msg("A lock can only be extended, and at most a year ahead")]
    BadLock,
    #[msg("Token rewards start once the collection is sold out")]
    NotSoldOut,
}

#[cfg(test)]
mod uri_tests {
    use super::*;
    #[test]
    fn folder_links_get_per_nft_files() {
        assert_eq!(collection_uri("https://a.b/c/"), "https://a.b/c/collection.json");
        assert_eq!(asset_uri("https://a.b/c/", 7), "https://a.b/c/7.json");
    }
    #[test]
    fn plain_links_are_shared() {
        assert_eq!(collection_uri("https://a.b/x.json"), "https://a.b/x.json");
        assert_eq!(asset_uri("https://a.b/x.json", 7), "https://a.b/x.json");
    }
    #[test]
    fn reveal_mapping_is_one_to_one() {
        for files in [1u32, 2, 7, 100] {
            for offset in 0..files {
                let mut seen = std::collections::HashSet::new();
                for n in 1..=files { let f = revealed_file(n, offset, files); assert!(f >= 1 && f <= files); assert!(seen.insert(f)); }
            }
        }
        assert_eq!(number_from_name("Frost Relics #12"), Some(12));
        assert_eq!(number_from_name("a #b #3"), Some(3));
        assert_eq!(number_from_name("nope"), None);
    }
    #[test]
    fn longest_folder_link_fits_core() {
        let base = format!("https://{}/", "a".repeat(MAX_URI_LEN - 9));
        assert!(asset_uri(&base, 999_999).len() <= MAX_URI_LEN + 16);
    }
}
