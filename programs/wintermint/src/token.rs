//! QUMINT token features (EXPERIMENTAL, UNAUDITED).
//!
//! - **TokenConfig** ["token"]: the QUMINT mint (set once, then locked) and the fee waiver tiers.
//! - **Seal Vault** ["vault", opener, id]: QUMINT held under a seal. The owner wallet alone can't
//!   move it; only a seal-signed Withdraw can, in two steps like NFTs
//!   (`vault_stage` checks the signature, `vault_execute` applies it).
//! - **Fee waiver**: mint and buy accept [TokenConfig, Vault] as remaining accounts and
//!   lower the platform fee for the vault's owner. Old clients that pass nothing pay the
//!   normal fee, so nothing breaks.
//! - **Token rewards** ["trewards", launch]: QUMINT shared per NFT of a sold-out collection
//!   (Quantum Quackers). Each NFT claims its share; unclaimed QUMINT travels with the NFT.
//!
//! New state lives in new accounts only: Platform, Launch and SealState keep their layouts,
//! so this ships as an upgrade over the live program.

use anchor_lang::prelude::*;
use anchor_spl::associated_token::{self, get_associated_token_address_with_program_id, AssociatedToken};
use anchor_spl::token_interface::{self, Mint, TokenAccount, TokenInterface, TransferChecked};
use wm_msg::{VaultAction, VaultMessage, SEAL_LEN};

use crate::rules::*;
use crate::token_rules::*;
use crate::{Launch, Platform, SealState, WmError, LAUNCH_SEED, PLATFORM_SEED, SEAL_SEED};

pub const TOKEN_CONFIG_SEED: &[u8] = b"token";
pub const VAULT_SEED: &[u8] = b"vault";
pub const VAULT_INTENT_SEED: &[u8] = b"vintent";
pub const TOKEN_REWARDS_SEED: &[u8] = b"trewards";
pub const TOKEN_CLAIM_SEED: &[u8] = b"tclaim";

// ---------- state ----------

#[account]
#[derive(InitSpace)]
pub struct TokenConfig {
    /// The QUMINT mint. Default (all zeros) until set; once set it can never change.
    pub mint: Pubkey,
    pub tiers: [WaiverTier; WAIVER_TIERS],
    pub bump: u8,
}

/// One Seal Vault. Its token account is the associated token account of this PDA.
#[account]
#[derive(InitSpace)]
pub struct Vault {
    /// Client-chosen id (the site derives it from the backup seed, so a seed alone finds its vaults).
    pub id: [u8; 32],
    /// Wallet that opened the vault. Part of the address, so nobody can take a vault id first.
    pub opener: Pubkey,
    /// Wallet that gets this vault's mint spots and fee waiver. Changed only by a seal-signed Withdraw.
    pub owner: Pubkey,
    pub mint: Pubkey,
    pub current_seal: [u8; SEAL_LEN],
    /// Seals broken so far.
    pub nonce: u64,
    /// Tokens that have waited `WAIVER_DELAY_SECS` and count for the waiver.
    pub settled: u64,
    /// Tokens still waiting, since `pending_since`.
    pub pending: u64,
    pub pending_since: i64,
    /// Withdrawals refused before this time. Only ever extended.
    pub lock_until: i64,
    pub opened_ts: i64,
    pub bump: u8,
}

impl Vault {
    pub fn total(&self) -> u64 {
        self.settled.saturating_add(self.pending)
    }
}

/// The vault action as it travels in an instruction. Mirrors `wm_msg::VaultAction`.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq, InitSpace)]
pub enum VaultSealAction {
    Withdraw { amount: u64, recipient: Pubkey, next_seal: [u8; SEAL_LEN] },
    SetLock { lock_until: i64, next_seal: [u8; SEAL_LEN] },
}

impl From<VaultSealAction> for VaultAction {
    fn from(a: VaultSealAction) -> Self {
        match a {
            VaultSealAction::Withdraw { amount, recipient, next_seal } => {
                VaultAction::Withdraw { amount, recipient: recipient.to_bytes(), next_seal }
            }
            VaultSealAction::SetLock { lock_until, next_seal } => VaultAction::SetLock { lock_until, next_seal },
        }
    }
}

#[account]
#[derive(InitSpace)]
pub struct VaultIntent {
    pub payer: Pubkey,
    pub vault: Pubkey,
    pub nonce: u64,
    pub action: VaultSealAction,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct TokenRewards {
    pub launch: Pubkey,
    pub mint: Pubkey,
    /// Tokens per NFT so far, x REWARD_SCALE.
    pub per_nft: u128,
    /// Everything ever deposited (for the public dashboard).
    pub total_in: u64,
    pub bump: u8,
}

/// How much of the token rewards one NFT has already claimed. ["tclaim", seal].
#[account]
#[derive(InitSpace)]
pub struct TokenClaim {
    pub debt: u128,
    pub bump: u8,
}

// ---------- events ----------

#[event]
pub struct TokenConfigSet { pub mint: Pubkey, pub tiers: [WaiverTier; WAIVER_TIERS] }
#[event]
pub struct VaultOpened { pub vault: Pubkey, pub owner: Pubkey, pub seal: [u8; SEAL_LEN] }
#[event]
pub struct VaultDeposited { pub vault: Pubkey, pub amount: u64, pub total: u64 }
#[event]
pub struct VaultSealInstalled { pub vault: Pubkey, pub nonce: u64, pub seal: [u8; SEAL_LEN], pub owner: Pubkey, pub withdrawn: u64, pub lock_until: i64 }
/// A signed vault action that couldn't be honoured: the seal rotated, nothing else changed.
/// reason 1 = more than the vault holds, 2 = vault locked, 3 = lock not allowed (shorter, or > 1 year),
/// 4 = the recipient can't be paid (it is the vault itself, or its token account is not its own or is frozen).
#[event]
pub struct VaultActionRefused { pub vault: Pubkey, pub nonce: u64, pub reason: u8 }
#[event]
pub struct TokenRewardsAdded { pub launch: Pubkey, pub amount: u64, pub nfts: u32 }
#[event]
pub struct TokenRewardsClaimed { pub asset: Pubkey, pub owner: Pubkey, pub amount: u64 }

// ---------- handlers ----------

pub fn set_token_config(ctx: Context<SetTokenConfig>, tiers: [WaiverTier; WAIVER_TIERS]) -> Result<()> {
    require!(tiers_are_valid(&tiers), WmError::BadAction);
    let c = &mut ctx.accounts.config;
    let mint = ctx.accounts.mint.key();
    require!(c.mint == Pubkey::default() || c.mint == mint, WmError::MintLocked);
    c.mint = mint;
    c.tiers = tiers;
    c.bump = ctx.bumps.config;
    emit!(TokenConfigSet { mint, tiers });
    Ok(())
}

pub fn vault_open(ctx: Context<VaultOpen>, id: [u8; 32], initial_seal: [u8; SEAL_LEN]) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let v = &mut ctx.accounts.vault;
    v.id = id;
    v.opener = ctx.accounts.owner.key();
    v.owner = ctx.accounts.owner.key();
    v.mint = ctx.accounts.mint.key();
    v.current_seal = initial_seal;
    v.nonce = 0;
    v.settled = 0;
    v.pending = 0;
    v.pending_since = now;
    v.lock_until = 0;
    v.opened_ts = now;
    v.bump = ctx.bumps.vault;
    emit!(VaultOpened { vault: v.key(), owner: v.owner, seal: initial_seal });
    Ok(())
}

/// The vault's owner wallet adds tokens. Only the owner: anyone else could keep
/// restarting the 24 h waiver wait with dust deposits.
pub fn vault_deposit(ctx: Context<VaultDeposit>, amount: u64) -> Result<()> {
    require!(amount > 0, WmError::BadAction);
    let a = &ctx.accounts;
    token_interface::transfer_checked(
        CpiContext::new(
            a.token_program.key(),
            TransferChecked {
                from: a.from.to_account_info(),
                mint: a.mint.to_account_info(),
                to: a.vault_tokens.to_account_info(),
                authority: a.depositor.to_account_info(),
            },
        ),
        amount,
        a.mint.decimals,
    )?;
    // Count what actually arrived (a token with a transfer fee delivers less).
    ctx.accounts.vault_tokens.reload()?;
    let now = Clock::get()?.unix_timestamp;
    let v = &mut ctx.accounts.vault;
    let arrived = ctx.accounts.vault_tokens.amount.saturating_sub(v.total());
    let (s, p, since) = book_deposit(v.settled, v.pending, v.pending_since, now, arrived).ok_or(WmError::Math)?;
    v.settled = s;
    v.pending = p;
    v.pending_since = since;
    emit!(VaultDeposited { vault: v.key(), amount: arrived, total: v.total() });
    Ok(())
}

/// Step 1: post a seal-signed vault action. The signature is checked here.
pub fn vault_stage(ctx: Context<VaultStage>, nonce: u64, action: VaultSealAction, signature: Vec<u8>) -> Result<()> {
    let v = &ctx.accounts.vault;
    require!(nonce == v.nonce, WmError::StaleNonce);
    let act: VaultAction = action.into();
    require!(vault_action_is_sane(&v.current_seal, &act), WmError::BadAction);
    let msg = VaultMessage { program_id: crate::ID.to_bytes(), vault: v.key().to_bytes(), nonce, action: act };
    require!(vault_seal_signed(&v.current_seal, &msg, &signature), WmError::BadSignature);
    let i = &mut ctx.accounts.intent;
    i.payer = ctx.accounts.payer.key();
    i.vault = v.key();
    i.nonce = nonce;
    i.action = action;
    i.bump = ctx.bumps.intent;
    Ok(())
}

/// Step 2: apply an approved vault action. Anyone may send it; the seal already decided.
pub fn vault_execute(ctx: Context<VaultExecute>) -> Result<()> {
    let action = ctx.accounts.intent.action;
    let nonce = ctx.accounts.intent.nonce;
    let (cur_nonce, settled, pending, lock_until_cur, id, opener, bump) = {
        let v = &ctx.accounts.vault;
        (v.nonce, v.settled, v.pending, v.lock_until, v.id, v.opener, v.bump)
    };
    require!(nonce == cur_nonce, WmError::StaleNonce);
    let now = Clock::get()?.unix_timestamp;
    let vault_key = ctx.accounts.vault.key();
    let mut withdrawn = 0;
    let mut refused = false;
    let next = match action {
        VaultSealAction::Withdraw { amount, recipient, next_seal } => {
            require_keys_eq!(ctx.accounts.recipient.key(), recipient, WmError::WrongRecipient);
            // A seal key may sign only one message, so a signed action must always be
            // consumable: if it can't be honoured (vault locked, too much asked), the seal
            // still rotates and nothing else changes. Never refuse it with an error.
            let booked = if amount > 0 { book_withdraw(settled, pending, amount) } else { Some((settled, pending)) };
            let allowed = booked.is_some() && (amount == 0 || now >= lock_until_cur);
            // The same rule covers a recipient that can't be paid. The vault's own address is
            // never a valid recipient (it can't own itself). For a real payout the recipient's
            // token account must be its associated account and still belong to it: the holder of
            // a classic token account can hand it to another key or it can be frozen, after the
            // action was signed, so this can't be an account constraint (that would be an error).
            let payable = recipient != vault_key
                && (amount == 0 || !allowed || recipient_can_be_paid(ctx.accounts, &recipient)?);
            if !allowed || !payable {
                let reason = if booked.is_none() { 1 } else if !allowed { 2 } else { 4 };
                emit!(VaultActionRefused { vault: vault_key, nonce, reason });
                refused = true;
            } else if amount > 0 {
                let (s, p) = booked.ok_or(WmError::Math)?;
                let a = &ctx.accounts;
                let bump = [bump];
                let seeds: &[&[&[u8]]] = &[&[VAULT_SEED, opener.as_ref(), &id, &bump]];
                token_interface::transfer_checked(
                    CpiContext::new(
                        a.token_program.key(),
                        TransferChecked {
                            from: a.vault_tokens.to_account_info(),
                            mint: a.mint.to_account_info(),
                            to: a.recipient_tokens.to_account_info(),
                            authority: a.vault.to_account_info(),
                        },
                    )
                    .with_signer(seeds),
                    amount,
                    a.mint.decimals,
                )?;
                let v = &mut ctx.accounts.vault;
                v.settled = s;
                v.pending = p;
                withdrawn = amount;
            }
            let v = &mut ctx.accounts.vault;
            if !refused && v.owner != recipient {
                // A new owner waits the full delay again, so one vault can't hop between
                // wallets to give each of them the fee waiver.
                let (s, p, since) = rehome(v.settled, v.pending, now);
                v.settled = s;
                v.pending = p;
                v.pending_since = since;
            }
            if !refused {
                v.owner = recipient;
            }
            next_seal
        }
        VaultSealAction::SetLock { lock_until, next_seal } => {
            if lock_is_valid(lock_until_cur, lock_until, now) {
                ctx.accounts.vault.lock_until = lock_until;
            } else {
                emit!(VaultActionRefused { vault: vault_key, nonce, reason: 3 });
                refused = true;
            }
            next_seal
        }
    };
    let v = &mut ctx.accounts.vault;
    v.current_seal = next;
    v.nonce = nonce + 1;
    emit!(VaultSealInstalled { vault: vault_key, nonce: nonce + 1, seal: next, owner: v.owner, withdrawn, lock_until: v.lock_until });
    Ok(())
}

/// Make sure the recipient's token account can take a payout, creating it if it doesn't exist
/// (the executor pays its rent). `Ok(false)` = the seal holder named a recipient that can't be
/// paid: the caller refuses the action and rotates the seal. `Err` = the executor passed the
/// wrong account, which is the executor's mistake and must not burn the signed action.
fn recipient_can_be_paid(a: &VaultExecute, recipient: &Pubkey) -> Result<bool> {
    let info = a.recipient_tokens.to_account_info();
    let expected = get_associated_token_address_with_program_id(recipient, &a.mint.key(), &a.token_program.key());
    require_keys_eq!(info.key(), expected, WmError::WrongRecipient);
    if info.owner == &anchor_lang::system_program::ID && info.data_is_empty() {
        associated_token::create_idempotent(CpiContext::new(
            a.associated_token_program.key(),
            associated_token::Create {
                payer: a.executor.to_account_info(),
                associated_token: info.clone(),
                authority: a.recipient.to_account_info(),
                mint: a.mint.to_account_info(),
                system_program: a.system_program.to_account_info(),
                token_program: a.token_program.to_account_info(),
            },
        ))?;
    }
    if info.owner != &a.token_program.key() {
        return Ok(false);
    }
    let Ok(t) = TokenAccount::try_deserialize(&mut &info.try_borrow_data()?[..]) else { return Ok(false) };
    Ok(t.owner == *recipient && t.mint == a.mint.key() && !t.is_frozen())
}

/// Return a stale vault intent's rent (the vault's seal has moved on). Same rule as NFT intents:
/// a live one holds a published seal signature, so it is finished with `vault_execute`, never closed.
pub fn vault_close_intent(ctx: Context<VaultCloseIntent>) -> Result<()> {
    let stale = ctx.accounts.intent.nonce < ctx.accounts.vault.nonce;
    require!(stale, WmError::NotAllowed);
    Ok(())
}

pub fn token_rewards_open(ctx: Context<TokenRewardsOpen>) -> Result<()> {
    let r = &mut ctx.accounts.rewards;
    r.launch = ctx.accounts.launch.key();
    r.mint = ctx.accounts.mint.key();
    r.per_nft = 0;
    r.total_in = 0;
    r.bump = ctx.bumps.rewards;
    Ok(())
}

/// Anyone (normally the rewards bot) adds QUMINT, shared evenly per NFT.
/// Only for sold-out collections, so every NFT that will ever exist starts from zero.
pub fn token_rewards_deposit(ctx: Context<TokenRewardsDeposit>, amount: u64) -> Result<()> {
    let l = &ctx.accounts.launch;
    require!(l.minted > 0 && l.minted >= l.max_supply, WmError::NotSoldOut);
    let before = ctx.accounts.reward_tokens.amount;
    let a = &ctx.accounts;
    token_interface::transfer_checked(
        CpiContext::new(
            a.token_program.key(),
            TransferChecked {
                from: a.from.to_account_info(),
                mint: a.mint.to_account_info(),
                to: a.reward_tokens.to_account_info(),
                authority: a.depositor.to_account_info(),
            },
        ),
        amount,
        a.mint.decimals,
    )?;
    ctx.accounts.reward_tokens.reload()?;
    let arrived = ctx.accounts.reward_tokens.amount.saturating_sub(before);
    require!(arrived > 0, WmError::NothingToClaim);
    let minted = ctx.accounts.launch.minted;
    let r = &mut ctx.accounts.rewards;
    r.per_nft = reward_index_add(r.per_nft, arrived, minted);
    r.total_in = r.total_in.saturating_add(arrived);
    emit!(TokenRewardsAdded { launch: r.launch, amount: arrived, nfts: minted });
    Ok(())
}

/// Pay an NFT's unclaimed QUMINT to its current owner. Anyone may send it (and pays
/// the small account rents); the tokens always go to the owner recorded in the Core asset.
pub fn token_rewards_claim(ctx: Context<TokenRewardsClaim>) -> Result<()> {
    let owner = core_asset_owner(&ctx.accounts.asset.try_borrow_data()?).ok_or(WmError::NotCoreAsset)?;
    require!(ctx.accounts.owner.key().to_bytes() == owner, WmError::WrongRecipient);
    let index = ctx.accounts.rewards.per_nft;
    let claim = &mut ctx.accounts.claim;
    claim.bump = ctx.bumps.claim;
    let amount = pending_reward(index, claim.debt);
    require!(amount > 0, WmError::NothingToClaim);
    claim.debt = index;
    let a = &ctx.accounts;
    let launch = a.rewards.launch;
    let bump = [a.rewards.bump];
    let seeds: &[&[&[u8]]] = &[&[TOKEN_REWARDS_SEED, launch.as_ref(), &bump]];
    token_interface::transfer_checked(
        CpiContext::new(
            a.token_program.key(),
            TransferChecked {
                from: a.reward_tokens.to_account_info(),
                mint: a.mint.to_account_info(),
                to: a.owner_tokens.to_account_info(),
                authority: a.rewards.to_account_info(),
            },
        )
        .with_signer(seeds),
        amount,
        a.mint.decimals,
    )?;
    emit!(TokenRewardsClaimed { asset: a.asset.key(), owner: a.owner.key(), amount });
    Ok(())
}

/// The platform fee for `wallet`, lowered if `remaining` = [TokenConfig, Vault] shows a vault
/// that `wallet` owns. Anything else (no accounts, wrong accounts) means the normal fee:
/// a client can only ever lower its fee with a real vault.
pub fn fee_for(base_bps: u16, wallet: &Pubkey, remaining: &[AccountInfo]) -> Result<u16> {
    let [config_info, vault_info, ..] = remaining else { return Ok(base_bps) };
    let (config_key, _) = Pubkey::find_program_address(&[TOKEN_CONFIG_SEED], &crate::ID);
    if config_info.key() != config_key || config_info.owner != &crate::ID || vault_info.owner != &crate::ID {
        return Ok(base_bps);
    }
    let config = TokenConfig::try_deserialize(&mut &config_info.try_borrow_data()?[..])?;
    let vault = Vault::try_deserialize(&mut &vault_info.try_borrow_data()?[..])?;
    let (vault_key, _) = Pubkey::find_program_address(&[VAULT_SEED, vault.opener.as_ref(), &vault.id], &crate::ID);
    if vault_info.key() != vault_key || vault.owner != *wallet || config.mint == Pubkey::default() || vault.mint != config.mint {
        return Ok(base_bps);
    }
    let now = Clock::get()?.unix_timestamp;
    let counted = counted_amount(vault.settled, vault.pending, vault.pending_since, now);
    Ok(waived_fee_bps(base_bps, counted, &config.tiers))
}

// ---------- accounts ----------

#[derive(Accounts)]
pub struct SetTokenConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(seeds = [PLATFORM_SEED], bump = platform.bump, has_one = admin @ WmError::NotAllowed)]
    pub platform: Account<'info, Platform>,
    #[account(init_if_needed, payer = admin, space = 8 + TokenConfig::INIT_SPACE, seeds = [TOKEN_CONFIG_SEED], bump)]
    pub config: Account<'info, TokenConfig>,
    pub mint: InterfaceAccount<'info, Mint>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(id: [u8; 32])]
pub struct VaultOpen<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(seeds = [TOKEN_CONFIG_SEED], bump = config.bump, has_one = mint)]
    pub config: Account<'info, TokenConfig>,
    #[account(mint::token_program = token_program)]
    pub mint: InterfaceAccount<'info, Mint>,
    #[account(init, payer = owner, space = 8 + Vault::INIT_SPACE, seeds = [VAULT_SEED, owner.key().as_ref(), id.as_ref()], bump)]
    pub vault: Account<'info, Vault>,
    // init_if_needed: anyone can create this token account first (its address is predictable).
    // With plain `init` that would block the vault for good. Its authority is always the vault PDA.
    #[account(init_if_needed, payer = owner, associated_token::mint = mint, associated_token::authority = vault,
        associated_token::token_program = token_program)]
    pub vault_tokens: InterfaceAccount<'info, TokenAccount>,
    pub token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct VaultDeposit<'info> {
    pub depositor: Signer<'info>,
    #[account(mut, seeds = [VAULT_SEED, vault.opener.as_ref(), vault.id.as_ref()], bump = vault.bump, has_one = mint,
        constraint = vault.owner == depositor.key() @ WmError::NotAllowed)]
    pub vault: Account<'info, Vault>,
    pub mint: InterfaceAccount<'info, Mint>,
    #[account(mut, token::mint = mint, token::authority = depositor, token::token_program = token_program)]
    pub from: InterfaceAccount<'info, TokenAccount>,
    #[account(mut, associated_token::mint = mint, associated_token::authority = vault,
        associated_token::token_program = token_program)]
    pub vault_tokens: InterfaceAccount<'info, TokenAccount>,
    pub token_program: Interface<'info, TokenInterface>,
}

/// Kept to four accounts so the 849-byte signature fits in one transaction.
#[derive(Accounts)]
pub struct VaultStage<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [VAULT_SEED, vault.opener.as_ref(), vault.id.as_ref()], bump = vault.bump)]
    pub vault: Account<'info, Vault>,
    #[account(init, payer = payer, space = 8 + VaultIntent::INIT_SPACE,
        seeds = [VAULT_INTENT_SEED, vault.key().as_ref(), payer.key().as_ref()], bump)]
    pub intent: Account<'info, VaultIntent>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct VaultExecute<'info> {
    #[account(mut)]
    pub executor: Signer<'info>,
    #[account(mut, close = intent_payer, has_one = vault,
        seeds = [VAULT_INTENT_SEED, vault.key().as_ref(), intent.payer.as_ref()], bump = intent.bump)]
    pub intent: Account<'info, VaultIntent>,
    /// CHECK: gets the intent's rent back.
    #[account(mut, address = intent.payer)]
    pub intent_payer: UncheckedAccount<'info>,
    #[account(mut, seeds = [VAULT_SEED, vault.opener.as_ref(), vault.id.as_ref()], bump = vault.bump, has_one = mint)]
    pub vault: Account<'info, Vault>,
    pub mint: InterfaceAccount<'info, Mint>,
    #[account(mut, associated_token::mint = mint, associated_token::authority = vault,
        associated_token::token_program = token_program)]
    pub vault_tokens: InterfaceAccount<'info, TokenAccount>,
    /// CHECK: the wallet the seal signed for (checked in the handler). For SetLock pass any account.
    pub recipient: UncheckedAccount<'info>,
    /// CHECK: the recipient's associated token account. Checked in the handler, and created there
    /// if missing (the executor pays its rent), only when tokens are actually paid out.
    #[account(mut)]
    pub recipient_tokens: UncheckedAccount<'info>,
    pub token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct VaultCloseIntent<'info> {
    pub closer: Signer<'info>,
    #[account(mut, close = intent_payer, has_one = vault)]
    pub intent: Account<'info, VaultIntent>,
    /// CHECK: gets the rent back.
    #[account(mut, address = intent.payer)]
    pub intent_payer: UncheckedAccount<'info>,
    pub vault: Account<'info, Vault>,
}

#[derive(Accounts)]
pub struct TokenRewardsOpen<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(seeds = [PLATFORM_SEED], bump = platform.bump, has_one = admin @ WmError::NotAllowed)]
    pub platform: Account<'info, Platform>,
    #[account(seeds = [TOKEN_CONFIG_SEED], bump = config.bump, has_one = mint)]
    pub config: Account<'info, TokenConfig>,
    #[account(mint::token_program = token_program)]
    pub mint: InterfaceAccount<'info, Mint>,
    pub launch: Account<'info, Launch>,
    #[account(init, payer = admin, space = 8 + TokenRewards::INIT_SPACE, seeds = [TOKEN_REWARDS_SEED, launch.key().as_ref()], bump)]
    pub rewards: Account<'info, TokenRewards>,
    // init_if_needed: see vault_tokens. A stranger pre-creating this account must not block the pool.
    #[account(init_if_needed, payer = admin, associated_token::mint = mint, associated_token::authority = rewards,
        associated_token::token_program = token_program)]
    pub reward_tokens: InterfaceAccount<'info, TokenAccount>,
    pub token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct TokenRewardsDeposit<'info> {
    pub depositor: Signer<'info>,
    #[account(address = rewards.launch)]
    pub launch: Account<'info, Launch>,
    #[account(mut, seeds = [TOKEN_REWARDS_SEED, launch.key().as_ref()], bump = rewards.bump, has_one = mint)]
    pub rewards: Account<'info, TokenRewards>,
    pub mint: InterfaceAccount<'info, Mint>,
    #[account(mut, token::mint = mint, token::authority = depositor, token::token_program = token_program)]
    pub from: InterfaceAccount<'info, TokenAccount>,
    #[account(mut, associated_token::mint = mint, associated_token::authority = rewards,
        associated_token::token_program = token_program)]
    pub reward_tokens: InterfaceAccount<'info, TokenAccount>,
    pub token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
pub struct TokenRewardsClaim<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [SEAL_SEED, seal.asset.as_ref()], bump = seal.bump)]
    pub seal: Account<'info, SealState>,
    /// CHECK: the sealed Core asset; its owner is read in the handler.
    #[account(address = seal.asset, owner = mpl_core::ID)]
    pub asset: UncheckedAccount<'info>,
    #[account(seeds = [LAUNCH_SEED, seal.collection.as_ref()], bump = launch.bump)]
    pub launch: Account<'info, Launch>,
    #[account(seeds = [TOKEN_REWARDS_SEED, launch.key().as_ref()], bump = rewards.bump, has_one = mint)]
    pub rewards: Account<'info, TokenRewards>,
    pub mint: InterfaceAccount<'info, Mint>,
    #[account(mut, associated_token::mint = mint, associated_token::authority = rewards,
        associated_token::token_program = token_program)]
    pub reward_tokens: InterfaceAccount<'info, TokenAccount>,
    #[account(init_if_needed, payer = payer, space = 8 + TokenClaim::INIT_SPACE,
        seeds = [TOKEN_CLAIM_SEED, seal.key().as_ref()], bump)]
    pub claim: Account<'info, TokenClaim>,
    /// CHECK: must be the asset's current owner (checked in the handler).
    pub owner: UncheckedAccount<'info>,
    #[account(init_if_needed, payer = payer, associated_token::mint = mint,
        associated_token::authority = owner, associated_token::token_program = token_program)]
    pub owner_tokens: InterfaceAccount<'info, TokenAccount>,
    pub token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}
