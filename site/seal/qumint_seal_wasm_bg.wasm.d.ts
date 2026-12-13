/* tslint:disable */
/* eslint-disable */
export const memory: WebAssembly.Memory;
export const check_seed_words: (a: number, b: number) => number;
export const message_digest: (a: number, b: number, c: number, d: number, e: bigint, f: number, g: number, h: number, i: bigint, j: number, k: number) => [number, number, number, number];
export const new_seed_words: () => [number, number, number, number];
export const seal_key: (a: number, b: number, c: number, d: number, e: bigint) => [number, number, number, number];
export const sign: (a: number, b: number, c: number, d: number, e: number, f: number, g: bigint, h: number, i: number, j: number, k: bigint, l: number, m: number) => [number, number, number, number];
export const sign_vault: (a: number, b: number, c: number, d: number, e: number, f: number, g: bigint, h: number, i: bigint, j: number, k: number, l: number, m: number) => [number, number, number, number];
export const vault_id: (a: number, b: number, c: bigint) => [number, number, number, number];
export const vault_message_digest: (a: number, b: number, c: number, d: number, e: bigint, f: number, g: bigint, h: number, i: number, j: number, k: number) => [number, number, number, number];
export const __wbindgen_exn_store: (a: number) => void;
export const __externref_table_alloc: () => number;
export const __wbindgen_externrefs: WebAssembly.Table;
export const __wbindgen_malloc: (a: number, b: number) => number;
export const __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
export const __wbindgen_free: (a: number, b: number, c: number) => void;
export const __externref_table_dealloc: (a: number) => void;
export const __wbindgen_start: () => void;
