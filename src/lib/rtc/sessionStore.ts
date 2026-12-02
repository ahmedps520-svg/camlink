import { fromBase64Url, toBase64Url } from '../util/bytes';
import { RESUME_WINDOW_MS, type DeviceInfo } from './protocol';

/**
 * A paired session survives a page reload: iOS discards background pages
 * freely, and a Home Screen app restarts from scratch when re-opened. The
 * session key is kept in this origin's localStorage, is useless without the
 * relay channel, and is erased on disconnect or expiry.
 */
export interface StoredSession {
  role: 'monitor' | 'camera';
  channel: string;
  keyRaw: Uint8Array<ArrayBuffer>;
  cameraId: string;
  /** Milliseconds since epoch. */
  createdAt: number;
  expiresAt: number;
  lastActive: number;
  peer: DeviceInfo | null;
  /** Relay list both devices agreed on at pairing time. */
  relays: string;
}

interface Serialised {
  v: 1;
  role: 'monitor' | 'camera';
  channel: string;
  key: string;
  cameraId: string;
  createdAt: number;
  expiresAt: number;
  lastActive: number;
  peer: DeviceInfo | null;
  relays: string;
}

const key = (role: StoredSession['role']) => `camlink.session.${role}`;

export function saveSession(session: StoredSession): void {
  const data: Serialised = {
    v: 1,
    role: session.role,
    channel: session.channel,
    key: toBase64Url(session.keyRaw),
    cameraId: session.cameraId,
    createdAt: session.createdAt,
    expiresAt: session.expiresAt,
    lastActive: session.lastActive,
    peer: session.peer,
    relays: session.relays,
  };
  try {
    localStorage.setItem(key(session.role), JSON.stringify(data));
  } catch {
    /* private browsing: the session simply will not survive a reload */
  }
}

export function touchSession(role: StoredSession['role'], now = Date.now()): void {
  try {
    const raw = localStorage.getItem(key(role));
    if (!raw) return;
    const data = JSON.parse(raw) as Serialised;
    data.lastActive = now;
    localStorage.setItem(key(role), JSON.stringify(data));
  } catch {
    /* ignore */
  }
}

export function clearSession(role: StoredSession['role']): void {
  try {
    localStorage.removeItem(key(role));
  } catch {
    /* ignore */
  }
}

/** Returns the stored session only if it has not expired and was live recently enough to be worth resuming. */
export function loadResumableSession(role: StoredSession['role'], now = Date.now()): StoredSession | null {
  let raw: string | null;
  try {
    raw = localStorage.getItem(key(role));
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const data = JSON.parse(raw) as Serialised;
    if (data.v !== 1 || data.role !== role || !/^[a-f0-9]{32}$/.test(data.channel)) throw new Error('bad shape');
    const keyRaw = fromBase64Url(data.key);
    if (keyRaw.length !== 32) throw new Error('bad key');
    if (now >= data.expiresAt || now - data.lastActive > RESUME_WINDOW_MS) {
      clearSession(role);
      return null;
    }
    return {
      role,
      channel: data.channel,
      keyRaw,
      cameraId: data.cameraId,
      createdAt: data.createdAt,
      expiresAt: data.expiresAt,
      lastActive: data.lastActive,
      peer: data.peer ?? null,
      relays: typeof data.relays === 'string' ? data.relays : '',
    };
  } catch {
    clearSession(role);
    return null;
  }
}
