// Runs a Noise test vector through this phone's Noise code (src/link/noise.ts) with whatever primitives are handed in:
// node:crypto in mobile/tests/link.test.ts, Android's JCA in the debug build's crypto check (CryptoCheck.tsx).
// Both sides play their part with the vector's fixed keys; every message must come out byte for byte, then open.

import { equal, fromHex, hex } from '../link/bytes.ts';
import { CipherState, HandshakeState, type PatternName, type Primitives } from '../link/noise.ts';
import type { FlynnVector } from './flynn-xxpsk2.ts';

export interface Vector {
  pattern: PatternName;
  prologue: string;
  initStatic: string;
  respStatic: string;
  initEphemeral: string;
  respEphemeral: string;
  /** Empty for a pattern without a psk. */
  psk: string;
  /** Checked when the vector gives one. */
  handshakeHash?: string;
  messages: { payload: string; ciphertext: string }[];
  /**
   * Who sends the first message after the handshake. The two vector sets differ:
   * - 'alternate' (the default): turns go on as in the handshake. cacophony's vectors.
   * - 'initiator': the initiator sends first, then the responder, each on its own nonce 0. flynn's vectors.
   * The evidence for flynn's order is the vectors themselves: messages 3 and 4 each end in a 16-byte GCM tag, which
   * comes out byte for byte only with the right sender's key and nonce 0; by chance that is a 2^-128 match. With the
   * initiator first all four XXpsk2 vectors (and XX) match; with turns going on, message 3 fails in every one
   * (mobile/tests/link.test.ts checks both ways).
   */
  afterHandshake?: 'alternate' | 'initiator';
}

/** A vector of flynn's (flynn-xxpsk2.ts) as the runner takes it. */
export function fromFlynn(v: FlynnVector): Vector {
  const { handshake, ...rest } = v;
  if (handshake !== 'Noise_XXpsk2_25519_AESGCM_SHA256') throw new Error(`not an XXpsk2 vector: ${handshake}`);
  return { pattern: 'XXpsk2', ...rest, afterHandshake: 'initiator' };
}

/** Null when every message matches; otherwise what went wrong first. */
export function runVector(p: Primitives, v: Vector): string | null {
  try {
    const keys = (secret: string) => {
      const privateKey = fromHex(secret);
      return { privateKey, publicKey: p.publicKeyOf(privateKey) };
    };
    const common = { prologue: fromHex(v.prologue), pattern: v.pattern, ...(v.psk ? { psk: fromHex(v.psk) } : {}) };
    const init = new HandshakeState(p, { ...common, initiator: true, s: keys(v.initStatic), e: keys(v.initEphemeral) });
    const resp = new HandshakeState(p, { ...common, initiator: false, s: keys(v.respStatic), e: keys(v.respEphemeral) });
    let transport: { init: { send: CipherState; receive: CipherState }; resp: { send: CipherState; receive: CipherState } } | null = null;
    let handshakeMessages = 0;
    for (const [i, message] of v.messages.entries()) {
      const payload = fromHex(message.payload);
      // The handshake goes back and forth, the initiator first; after it, see afterHandshake.
      if (!init.done) handshakeMessages = i + 1;
      const fromInit = init.done && v.afterHandshake === 'initiator' ? (i - handshakeMessages) % 2 === 0 : i % 2 === 0;
      let sent: Uint8Array;
      let opened: Uint8Array;
      if (!init.done) {
        sent = (fromInit ? init : resp).writeMessage(payload);
        opened = (fromInit ? resp : init).readMessage(sent);
      } else {
        transport ??= {
          init: { send: new CipherState(p, init.transportKeys().send), receive: new CipherState(p, init.transportKeys().receive) },
          resp: { send: new CipherState(p, resp.transportKeys().send), receive: new CipherState(p, resp.transportKeys().receive) },
        };
        sent = (fromInit ? transport.init : transport.resp).send.encryptWithAd(new Uint8Array(0), payload);
        opened = (fromInit ? transport.resp : transport.init).receive.decryptWithAd(new Uint8Array(0), sent);
      }
      if (hex(sent) !== message.ciphertext.toLowerCase()) return `message ${i}: ciphertext differs`;
      if (!equal(opened, payload)) return `message ${i}: did not open to the payload`;
      if (init.done && v.handshakeHash && i === 2 && hex(init.handshakeHash) !== v.handshakeHash.toLowerCase()) return 'handshake hash differs';
    }
    return null;
  } catch (error) {
    return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  }
}
