// Heavy, rarely-changing parts: Solana client, wallet bridge, seal engine (WASM inside).
import { Buffer } from 'buffer';
globalThis.Buffer = globalThis.Buffer || Buffer;
export * as C from './chain.js';
export * as Wl from './wallet.js';
export * as V from './vault.js';
export { default as bs58lib } from 'bs58';
