// The phone app's own Android bridge (android/src/main/java/com/ludyn/android/LudynAndroidModule.kt).
import { requireNativeView, requireOptionalNativeModule } from 'expo';
import type { ComponentType } from 'react';
import type { ViewProps } from 'react-native';
import { fromHex, hex } from '../../src/link/bytes.ts';
import type { Primitives } from '../../src/link/noise.ts';

export interface Insets {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface AppInfo {
  version: string;
  /** Epoch milliseconds the app was installed or last updated. */
  updatedAt: number;
}

/** Text another app shared in: ACTION_SEND, text/plain. */
export interface Shared {
  text: string;
  /** EXTRA_SUBJECT, often the page title when a browser shares a link; may be empty. */
  subject: string;
  /** The sending app's name as the phone shows it; empty when unknown (show 「分享來的」). */
  fromApp: string;
}

interface Native {
  newId(): string;
  appInfo(): AppInfo | null;
  insets(): Insets | null;
  takeShared(): Shared | null;
  takePairLink(): string | null;
  askCamera(): Promise<boolean>;
  hasCamera(): boolean;
  cryptoGenerateKeyPair(): { privateKey: string; publicKey: string };
  cryptoPublicKeyOf(privateKey: string): string;
  cryptoX25519(privateKey: string, publicKey: string): string;
  cryptoSha256(data: string): string;
  cryptoHmacSha256(key: string, data: string): string;
  cryptoAesGcmSeal(key: string, nonce: string, ad: string, plaintext: string): string;
  cryptoAesGcmOpen(key: string, nonce: string, ad: string, sealed: string): string | null;
  cryptoRandom(length: number): string;
  vaultSeal(plain: string): string;
  vaultOpen(sealed: string): string | null;
  phoneName(): string;
  mailboxUrl(): string;
  addListener(event: 'onInsets', listener: (insets: Insets) => void): { remove(): void };
  addListener(event: 'onShared', listener: (shared: Shared) => void): { remove(): void };
  addListener(event: 'onPairLink', listener: (event: { link: string }) => void): { remove(): void };
}

const native = requireOptionalNativeModule<Native>('LudynAndroid');

export function newId(): string {
  if (!native) throw new Error('LudynAndroid is not in this build');
  return native.newId();
}

export function appInfo(): AppInfo | null {
  return native?.appInfo() ?? null;
}

export function currentInsets(): Insets | null {
  return native?.insets() ?? null;
}

export function watchInsets(listener: (insets: Insets) => void): () => void {
  const subscription = native?.addListener('onInsets', listener);
  return () => subscription?.remove();
}

/** The share that opened the app, if any; given out once. */
export function takeShared(): Shared | null {
  return native?.takeShared() ?? null;
}

/** Shares that arrive while the app is open. */
export function watchShared(listener: (shared: Shared) => void): () => void {
  const subscription = native?.addListener('onShared', listener);
  return () => subscription?.remove();
}

/** Asks Android for the camera (after the app's own words); whether it may be used. */
export async function askCamera(): Promise<boolean> {
  return (await native?.askCamera()) ?? false;
}

export function hasCamera(): boolean {
  return native?.hasCamera() ?? false;
}

export interface ScannerProps extends ViewProps {
  /** Looking for a code: set again after a code that was not a pairing one. */
  active: boolean;
  onCode(event: { nativeEvent: { text: string } }): void;
  onTrouble(event: { nativeEvent: { why: 'no_permission' | 'no_camera' | 'camera_error' } }): void;
}

/** The scanner's preview and QR reader (QrScannerView.kt); null in a build without the module. */
export const ScannerView: ComponentType<ScannerProps> | null = native ? requireNativeView<ScannerProps>('LudynAndroid') : null;

/** The pairing link that opened the app (the computer's QR code), if any; given out once. */
export function takePairLink(): string | null {
  return native?.takePairLink() ?? null;
}

/** Pairing links opened while the app is open. */
export function watchPairLink(listener: (link: string) => void): () => void {
  const subscription = native?.addListener('onPairLink', (event: { link: string }) => listener(event.link));
  return () => subscription?.remove();
}

/** The Noise primitives from Android's JCA (LinkCrypto.kt); null in a build without the module. */
export function androidPrimitives(): Primitives | null {
  const n = native;
  if (!n) return null;
  return {
    generateKeyPair() {
      const pair = n.cryptoGenerateKeyPair();
      return { privateKey: fromHex(pair.privateKey), publicKey: fromHex(pair.publicKey) };
    },
    publicKeyOf: (privateKey) => fromHex(n.cryptoPublicKeyOf(hex(privateKey))),
    x25519: (privateKey, publicKey) => fromHex(n.cryptoX25519(hex(privateKey), hex(publicKey))),
    sha256: (data) => fromHex(n.cryptoSha256(hex(data))),
    hmacSha256: (key, data) => fromHex(n.cryptoHmacSha256(hex(key), hex(data))),
    aesGcmSeal: (key, nonce, ad, plaintext) => fromHex(n.cryptoAesGcmSeal(hex(key), hex(nonce), hex(ad), hex(plaintext))),
    aesGcmOpen(key, nonce, ad, sealed) {
      const opened = n.cryptoAesGcmOpen(hex(key), hex(nonce), hex(ad), hex(sealed));
      return opened === null ? null : fromHex(opened);
    },
    random: (length) => fromHex(n.cryptoRandom(length)),
  };
}

/** Seals bytes with the phone's Keystore key (LinkVault.kt), and opens them; null when the module is missing. */
export function vault(): { seal(plain: Uint8Array): Uint8Array; open(sealed: Uint8Array): Uint8Array | null } | null {
  const n = native;
  if (!n) return null;
  return {
    seal: (plain) => fromHex(n.vaultSeal(hex(plain))),
    open(sealed) {
      const opened = n.vaultOpen(hex(sealed));
      return opened === null ? null : fromHex(opened);
    },
  };
}

/** This phone's name as the computer will show it ("" when unknown). */
export function phoneName(): string {
  return native?.phoneName() ?? '';
}

/** The mailbox this build pairs through; "" for a build without one (no pairing). */
export function mailboxUrl(): string {
  return native?.mailboxUrl() ?? '';
}
