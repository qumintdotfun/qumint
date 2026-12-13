/* tslint:disable */
/* eslint-disable */

/**
 * True if the 24 words are a valid seed (checksum included).
 */
export function check_seed_words(words: string): boolean;

/**
 * sha256 digest of the canonical message. The site records (asset, nonce) -> digest
 * BEFORE asking for a signature, and refuses to sign a different digest for the same seal.
 * tag 1 = Transfer (a = new owner, price ignored), tag 2 = List (a ignored).
 */
export function message_digest(program_id: Uint8Array | number[], asset: Uint8Array | number[], nonce: bigint, tag: number, a: Uint8Array | number[], price: bigint, next_seal: Uint8Array | number[]): Uint8Array;

/**
 * A fresh random seed, as 24 recovery words (BIP-39 English list, 256-bit entropy).
 */
export function new_seed_words(): string;

/**
 * Public seal key (41 bytes) that guards `asset` at `nonce`.
 */
export function seal_key(words: string, asset: Uint8Array | number[], nonce: bigint): Uint8Array;

/**
 * The 849-byte seal signature. Deterministic: same words + same message = same bytes.
 */
export function sign(words: string, program_id: Uint8Array | number[], asset: Uint8Array | number[], nonce: bigint, tag: number, a: Uint8Array | number[], price: bigint, next_seal: Uint8Array | number[]): Uint8Array;

/**
 * The 849-byte vault seal signature. Deterministic.
 */
export function sign_vault(words: string, program_id: Uint8Array | number[], vault: Uint8Array | number[], nonce: bigint, tag: number, amount: bigint, recipient: Uint8Array | number[], next_seal: Uint8Array | number[]): Uint8Array;

/**
 * Vault id k for this seed: sha256("QUMINT/VAULT-ID" || seal_key(words, "QUMINT/VAULT-ID" padded, k)).
 * Derived from the words, so a restored seed finds its vaults again (k = 0, 1, 2...).
 */
export function vault_id(words: string, k: bigint): Uint8Array;

/**
 * Digest of a vault message, for the site's spend record (record it BEFORE signing).
 */
export function vault_message_digest(program_id: Uint8Array | number[], vault: Uint8Array | number[], nonce: bigint, tag: number, amount: bigint, recipient: Uint8Array | number[], next_seal: Uint8Array | number[]): Uint8Array;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly check_seed_words: (a: number, b: number) => number;
    readonly message_digest: (a: number, b: number, c: number, d: number, e: bigint, f: number, g: number, h: number, i: bigint, j: number, k: number) => [number, number, number, number];
    readonly new_seed_words: () => [number, number, number, number];
    readonly seal_key: (a: number, b: number, c: number, d: number, e: bigint) => [number, number, number, number];
    readonly sign: (a: number, b: number, c: number, d: number, e: number, f: number, g: bigint, h: number, i: number, j: number, k: bigint, l: number, m: number) => [number, number, number, number];
    readonly sign_vault: (a: number, b: number, c: number, d: number, e: number, f: number, g: bigint, h: number, i: bigint, j: number, k: number, l: number, m: number) => [number, number, number, number];
    readonly vault_id: (a: number, b: number, c: bigint) => [number, number, number, number];
    readonly vault_message_digest: (a: number, b: number, c: number, d: number, e: bigint, f: number, g: bigint, h: number, i: number, j: number, k: number) => [number, number, number, number];
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
