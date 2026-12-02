import { createLogger } from '../util/log';

const log = createLogger('ice');

/**
 * STUN lets each device learn its public address so two devices on different
 * networks can still connect directly. On a shared LAN it is not even needed:
 * host candidates connect on their own.
 */
export const DEFAULT_STUN_SERVERS: RTCIceServer[] = [
  { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] },
];

export interface UserIceSettings {
  /** One or more TURN URLs separated by commas or spaces, e.g. "turn:turn.example.com:3478?transport=udp". */
  turnUrls: string;
  username: string;
  credential: string;
  /** Diagnostics: only use relay candidates. Proves the TURN server works. */
  relayOnly: boolean;
}

export interface IceSetup {
  servers: RTCIceServer[];
  hasTurn: boolean;
  relayOnly: boolean;
  /** Where the TURN configuration came from, for the diagnostics sheet. */
  turnSource: 'none' | 'settings' | 'build' | 'endpoint';
}

const STORAGE_KEY = 'camlink.ice';

export function loadUserIceSettings(): UserIceSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<UserIceSettings>;
      return {
        turnUrls: typeof parsed.turnUrls === 'string' ? parsed.turnUrls : '',
        username: typeof parsed.username === 'string' ? parsed.username : '',
        credential: typeof parsed.credential === 'string' ? parsed.credential : '',
        relayOnly: parsed.relayOnly === true,
      };
    }
  } catch {
    /* fall through */
  }
  return { turnUrls: '', username: '', credential: '', relayOnly: false };
}

export function saveUserIceSettings(settings: UserIceSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    /* storage unavailable */
  }
}

export function parseTurnUrls(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter((s) => /^turns?:/i.test(s));
}

function hasTurnUrl(servers: RTCIceServer[]): boolean {
  return servers.some((s) => (Array.isArray(s.urls) ? s.urls : [s.urls]).some((u) => /^turns?:/i.test(u)));
}

function isIceServerList(value: unknown): value is RTCIceServer[] {
  return (
    Array.isArray(value) &&
    value.every((s) => s && typeof s === 'object' && ('urls' in s) && (typeof s.urls === 'string' || Array.isArray(s.urls)))
  );
}

let endpointCache: { at: number; servers: RTCIceServer[] } | null = null;
const ENDPOINT_CACHE_MS = 30 * 60 * 1000;

async function fetchEndpointServers(url: string): Promise<RTCIceServer[] | null> {
  if (endpointCache && Date.now() - endpointCache.at < ENDPOINT_CACHE_MS) return endpointCache.servers;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const response = await fetch(url, { signal: controller.signal, cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const json = (await response.json()) as { iceServers?: unknown };
    if (!isIceServerList(json.iceServers)) throw new Error('unexpected response shape');
    endpointCache = { at: Date.now(), servers: json.iceServers };
    return json.iceServers;
  } catch (err) {
    log.warn('TURN credential endpoint failed:', err);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Builds the ICE server list, in priority order:
 *   1. TURN server typed into Settings on this device
 *   2. VITE_TURN_CREDENTIALS_URL (short-lived credentials, e.g. from the Cloudflare relay worker)
 *   3. VITE_ICE_SERVERS (static JSON baked into the build)
 *   4. public STUN only — direct connections, no relay fallback
 */
export async function resolveIceSetup(): Promise<IceSetup> {
  const user = loadUserIceSettings();
  const userTurn = parseTurnUrls(user.turnUrls);
  if (userTurn.length > 0) {
    return {
      servers: [
        ...DEFAULT_STUN_SERVERS,
        { urls: userTurn, username: user.username || undefined, credential: user.credential || undefined },
      ],
      hasTurn: true,
      relayOnly: user.relayOnly,
      turnSource: 'settings',
    };
  }

  const endpoint = import.meta.env?.VITE_TURN_CREDENTIALS_URL?.trim();
  if (endpoint) {
    const servers = await fetchEndpointServers(endpoint);
    if (servers && servers.length > 0) {
      return { servers, hasTurn: hasTurnUrl(servers), relayOnly: false, turnSource: 'endpoint' };
    }
  }

  const baked = import.meta.env?.VITE_ICE_SERVERS?.trim();
  if (baked) {
    try {
      const parsed: unknown = JSON.parse(baked);
      if (isIceServerList(parsed) && parsed.length > 0) {
        return { servers: parsed, hasTurn: hasTurnUrl(parsed), relayOnly: false, turnSource: 'build' };
      }
      log.warn('VITE_ICE_SERVERS is not a list of ICE servers; ignoring it');
    } catch {
      log.warn('VITE_ICE_SERVERS is not valid JSON; ignoring it');
    }
  }

  return { servers: DEFAULT_STUN_SERVERS, hasTurn: false, relayOnly: false, turnSource: 'none' };
}

/** Union of two ICE server lists without duplicate URL sets. */
export function mergeIceServers(a: RTCIceServer[], b: RTCIceServer[]): RTCIceServer[] {
  const seen = new Set<string>();
  const out: RTCIceServer[] = [];
  for (const server of [...a, ...b]) {
    const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
    const key = `${[...urls].sort().join('|')}|${server.username ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(server);
  }
  return out;
}
