import { concatBytes, randomBytes, toHex, utf8 } from '../util/bytes';

/**
 * Cryptographic primitives for pairing and signaling. Everything is WebCrypto
 * (HKDF-SHA-256, AES-256-GCM, ECDH P-256); there is no hand-rolled crypto.
 *
 * Signaling relays (public MQTT brokers, or a relay you host) are treated as
 * untrusted: they only ever see ciphertext and opaque channel names.
 */

const PROTOCOL_SALT = utf8('camlink/v1');
const NONCE_LENGTH = 12;

export async function sha256(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', data));
}

export async function hkdf(
  ikm: Uint8Array<ArrayBuffer>,
  salt: Uint8Array<ArrayBuffer>,
  info: Uint8Array<ArrayBuffer>,
  length: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8);
  return new Uint8Array(bits);
}

export function importAesKey(raw: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

/** AES-GCM encrypt. Output is `nonce || ciphertext || tag`. */
export async function seal(
  key: CryptoKey,
  plaintext: Uint8Array<ArrayBuffer>,
  aad: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  const nonce = randomBytes(NONCE_LENGTH);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, additionalData: aad }, key, plaintext);
  return concatBytes(nonce, new Uint8Array(ct));
}

/** AES-GCM decrypt of `nonce || ciphertext || tag`. Throws when authentication fails. */
export async function unseal(
  key: CryptoKey,
  sealed: Uint8Array<ArrayBuffer>,
  aad: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  if (sealed.length < NONCE_LENGTH + 16) throw new Error('Sealed message too short');
  const nonce = sealed.slice(0, NONCE_LENGTH);
  const body = sealed.slice(NONCE_LENGTH);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce, additionalData: aad }, key, body);
  return new Uint8Array(pt);
}

export interface EcdhIdentity {
  privateKey: CryptoKey;
  /** Uncompressed P-256 point, 65 bytes. */
  publicRaw: Uint8Array<ArrayBuffer>;
}

export async function generateEcdhIdentity(): Promise<EcdhIdentity> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const publicRaw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  return { privateKey: pair.privateKey, publicRaw };
}

export async function ecdhSharedSecret(
  privateKey: CryptoKey,
  peerPublicRaw: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  if (peerPublicRaw.length !== 65 || peerPublicRaw[0] !== 0x04) throw new Error('Invalid peer public key');
  const peer = await crypto.subtle.importKey('raw', peerPublicRaw, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: peer }, privateKey, 256);
  return new Uint8Array(bits);
}

/** First 8 bytes of SHA-256(publicKey). Printed in the QR code so the camera can pin the monitor's key. */
export async function keyId(publicRaw: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  return (await sha256(publicRaw)).slice(0, 8);
}

export interface ChannelKeys {
  /** Opaque relay channel name (32 hex chars). Reveals nothing about the secret. */
  channel: string;
  key: CryptoKey;
}

/**
 * Keys for the short-lived pairing channel, derived only from the secret in the
 * QR code. Used for exactly two messages: the camera's `join` and the monitor's reply.
 */
export async function derivePairingKeys(secret: Uint8Array<ArrayBuffer>): Promise<ChannelKeys> {
  const channel = toHex(await hkdf(secret, PROTOCOL_SALT, utf8('pairing-channel'), 16));
  const key = await importAesKey(await hkdf(secret, PROTOCOL_SALT, utf8('pairing-key'), 32));
  return { channel, key };
}

export interface SessionSecrets {
  channel: string;
  /** Raw AES-256 key, kept so a session can be resumed after a page reload. */
  keyRaw: Uint8Array<ArrayBuffer>;
}

/**
 * Session keys come from an ephemeral ECDH exchange that is authenticated by the
 * pairing secret. Someone who photographs the QR code *after* pairing therefore
 * learns nothing: they hold the pairing secret but neither private key.
 */
export async function deriveSessionSecrets(
  sharedSecret: Uint8Array<ArrayBuffer>,
  pairingSecret: Uint8Array<ArrayBuffer>,
  cameraPublic: Uint8Array<ArrayBuffer>,
  monitorPublic: Uint8Array<ArrayBuffer>,
): Promise<SessionSecrets> {
  const transcript = await sha256(concatBytes(utf8('camlink/v1/session'), cameraPublic, monitorPublic));
  const master = await hkdf(sharedSecret, pairingSecret, transcript, 32);
  const channel = toHex(await hkdf(master, PROTOCOL_SALT, utf8('session-channel'), 16));
  const keyRaw = await hkdf(master, PROTOCOL_SALT, utf8('session-key'), 32);
  return { channel, keyRaw };
}
