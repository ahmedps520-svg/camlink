import { concatBytes, fromBase64Url, fromUtf8, toBase64Url, utf8 } from '../util/bytes';

/**
 * The pairing ticket is what the monitor encodes in its QR code.
 *
 *   byte 0        version (1)
 *   bytes 1..16   random 128-bit pairing secret
 *   bytes 17..20  expiry, seconds since the Unix epoch, big endian
 *   bytes 21..28  key id of the monitor's ephemeral ECDH public key
 *   bytes 29..    optional UTF-8 relay list, only when the monitor does not use
 *                 the relays compiled into the app
 *
 * It is carried in the URL fragment (`#/camera?p=...`), which browsers never
 * send to a server, so not even GitHub Pages sees it.
 */
export const TICKET_VERSION = 1;
export const SECRET_LENGTH = 16;
export const KEY_ID_LENGTH = 8;
const FIXED_LENGTH = 1 + SECRET_LENGTH + 4 + KEY_ID_LENGTH;
const MAX_RELAY_CONFIG_BYTES = 600;

export interface PairingTicket {
  version: number;
  secret: Uint8Array<ArrayBuffer>;
  /** Seconds since the Unix epoch. */
  expiresAt: number;
  monitorKeyId: Uint8Array<ArrayBuffer>;
  /** Relay list override (see `parseRelayConfig`), or undefined for the built-in list. */
  relays?: string;
}

export type PairingErrorCode = 'malformed' | 'version' | 'expired';

export class PairingError extends Error {
  readonly code: PairingErrorCode;
  constructor(code: PairingErrorCode, message: string) {
    super(message);
    this.name = 'PairingError';
    this.code = code;
  }
}

export function encodeTicket(ticket: PairingTicket): string {
  if (ticket.secret.length !== SECRET_LENGTH) throw new Error('Pairing secret must be 16 bytes');
  if (ticket.monitorKeyId.length !== KEY_ID_LENGTH) throw new Error('Key id must be 8 bytes');
  const exp = new Uint8Array(4);
  new DataView(exp.buffer).setUint32(0, ticket.expiresAt >>> 0, false);
  const relays = ticket.relays ? utf8(ticket.relays) : new Uint8Array(0);
  if (relays.length > MAX_RELAY_CONFIG_BYTES) throw new Error('Relay list is too long to fit in a pairing code');
  return toBase64Url(concatBytes(new Uint8Array([TICKET_VERSION]), ticket.secret, exp, ticket.monitorKeyId, relays));
}

export function decodeTicket(token: string): PairingTicket {
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = fromBase64Url(token.trim());
  } catch {
    throw new PairingError('malformed', 'This is not a CAMLINK pairing code.');
  }
  if (bytes.length < FIXED_LENGTH || bytes.length > FIXED_LENGTH + MAX_RELAY_CONFIG_BYTES) {
    throw new PairingError('malformed', 'This is not a CAMLINK pairing code.');
  }
  const version = bytes[0]!;
  if (version !== TICKET_VERSION) {
    throw new PairingError(
      'version',
      'This pairing code was made by a different CAMLINK version. Reload CAMLINK on both devices.',
    );
  }
  const secret = bytes.slice(1, 1 + SECRET_LENGTH);
  const expiresAt = new DataView(bytes.buffer, bytes.byteOffset + 1 + SECRET_LENGTH, 4).getUint32(0, false);
  const monitorKeyId = bytes.slice(1 + SECRET_LENGTH + 4, FIXED_LENGTH);
  let relays: string | undefined;
  if (bytes.length > FIXED_LENGTH) {
    try {
      relays = fromUtf8(bytes.slice(FIXED_LENGTH));
    } catch {
      throw new PairingError('malformed', 'This is not a CAMLINK pairing code.');
    }
  }
  return { version, secret, expiresAt, monitorKeyId, relays };
}

/** Clock skew we tolerate between the two devices before calling a code expired. */
export const EXPIRY_GRACE_SECONDS = 90;

export function assertNotExpired(ticket: PairingTicket, nowMs = Date.now()): void {
  if (nowMs / 1000 > ticket.expiresAt + EXPIRY_GRACE_SECONDS) {
    throw new PairingError('expired', 'This pairing code has expired. Scan the code currently shown on the monitor.');
  }
}

/** Absolute URL of the app shell, without hash or query. Works under any GitHub Pages sub-path. */
export function appBaseUrl(loc: Pick<Location, 'origin' | 'pathname'> = window.location): string {
  let path = loc.pathname;
  if (path.endsWith('index.html')) path = path.slice(0, -'index.html'.length);
  if (!path.endsWith('/')) path += '/';
  return `${loc.origin}${path}`;
}

export function buildPairingUrl(token: string, baseUrl: string = appBaseUrl()): string {
  return `${baseUrl}#/camera?p=${token}`;
}

/**
 * Pulls a pairing token out of whatever the scanner or the clipboard produced:
 * a full CAMLINK URL, or the bare token. Returns null for unrelated text, so the
 * scanner can ignore other QR codes in view.
 */
export function extractPairingToken(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const match = /[#?&]p=([A-Za-z0-9_-]{20,})/.exec(trimmed);
  if (match) return match[1]!;
  if (/^[A-Za-z0-9_-]{39,}$/.test(trimmed)) return trimmed;
  return null;
}
