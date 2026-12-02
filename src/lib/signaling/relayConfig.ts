/**
 * Where signaling messages travel. GitHub Pages can only serve static files, so
 * CAMLINK rendezvous over third-party or self-hosted relays instead:
 *
 *   mqtt:wss://host:port/path   any MQTT 3.1.1 broker reachable over secure WebSocket
 *   relay:wss://host[/prefix]   the CAMLINK room relay (server/relay-node, server/relay-cloudflare)
 *
 * Several relays are used at once. Each message is published to all of them and
 * de-duplicated on arrival, so signaling keeps working while at least one relay
 * is reachable from both devices.
 */
export type RelayKind = 'mqtt' | 'room';

export interface RelaySpec {
  kind: RelayKind;
  /** ws:// or wss:// URL, without credentials. */
  url: string;
  /** MQTT user name / password, written as `wss://user:pass@host` in the config. */
  username?: string;
  password?: string;
}

/**
 * Free public MQTT brokers used when nothing else is configured.
 *
 * Their operators publish them for testing, with no availability promise and
 * no privacy (anyone can subscribe to any topic). CAMLINK therefore uses four
 * independent operators in parallel and encrypts every payload end to end;
 * the brokers only ever see random-looking bytes on random-looking topics.
 * One of them listens on port 443, which gets through networks that block
 * unusual ports. For dependable use, host your own relay: see docs/SIGNALING.md.
 */
export const BUILT_IN_RELAYS = [
  'mqtt:wss://broker.emqx.io:8084/mqtt',
  'mqtt:wss://broker.hivemq.com:8884/mqtt',
  'mqtt:wss://test.mosquitto.org:8081/',
  'mqtt:wss://public:public@public.cloud.shiftr.io/',
].join(',');

export function parseRelayConfig(config: string): RelaySpec[] {
  const specs: RelaySpec[] = [];
  const seen = new Set<string>();
  for (const raw of config.split(/[\s,]+/)) {
    const entry = raw.trim();
    if (!entry) continue;
    const match = /^(mqtt|relay|room):(wss?:\/\/.+)$/i.exec(entry);
    if (!match) throw new Error(`Unrecognised relay "${entry}". Use mqtt:wss://… or relay:wss://…`);
    const kind: RelayKind = match[1]!.toLowerCase() === 'mqtt' ? 'mqtt' : 'room';
    let url: URL;
    try {
      url = new URL(match[2]!);
    } catch {
      throw new Error(`Invalid relay URL "${match[2]}"`);
    }
    if (url.protocol !== 'wss:' && url.protocol !== 'ws:') throw new Error(`Relay URL must use wss:// (${entry})`);
    // Browsers refuse credentials inside a WebSocket URL; MQTT carries them in its CONNECT packet instead.
    const username = url.username ? decodeURIComponent(url.username) : undefined;
    const password = url.password ? decodeURIComponent(url.password) : undefined;
    url.username = '';
    url.password = '';
    const normalised = kind === 'room' ? url.toString().replace(/\/$/, '') : url.toString();
    const id = `${kind}:${normalised}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const spec: RelaySpec = { kind, url: normalised };
    if (kind === 'mqtt' && username !== undefined) {
      spec.username = username;
      if (password !== undefined) spec.password = password;
    }
    specs.push(spec);
  }
  return specs;
}

export function formatRelayConfig(specs: RelaySpec[]): string {
  return specs
    .map((s) => {
      const url = new URL(s.url);
      if (s.username !== undefined) url.username = s.username;
      if (s.password !== undefined) url.password = s.password;
      const text = s.kind === 'room' ? url.toString().replace(/\/$/, '') : url.toString();
      return `${s.kind === 'mqtt' ? 'mqtt' : 'relay'}:${text}`;
    })
    .join(',');
}

export function relayLabel(spec: RelaySpec): string {
  try {
    return new URL(spec.url).host;
  } catch {
    return spec.url;
  }
}

const STORAGE_KEY = 'camlink.relays';

/** Relay list compiled into this build (GitHub Actions variable VITE_SIGNALING_RELAYS), else the public brokers. */
export function buildTimeRelayConfig(): string {
  const fromEnv = import.meta.env?.VITE_SIGNALING_RELAYS?.trim();
  return fromEnv ? fromEnv : BUILT_IN_RELAYS;
}

/** User override saved on this device from the Settings sheet, if any. */
export function storedRelayConfig(): string | null {
  try {
    const value = localStorage.getItem(STORAGE_KEY)?.trim();
    return value ? value : null;
  } catch {
    return null;
  }
}

export function saveRelayConfig(config: string | null): void {
  try {
    if (config && config.trim()) localStorage.setItem(STORAGE_KEY, config.trim());
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* storage unavailable (private mode) */
  }
}

/** The relay list this device should use right now. Falls back to the build default if the override is broken. */
export function effectiveRelayConfig(): { config: string; specs: RelaySpec[]; isOverride: boolean } {
  const stored = storedRelayConfig();
  if (stored) {
    try {
      const specs = parseRelayConfig(stored);
      if (specs.length > 0) return { config: stored, specs, isOverride: stored !== buildTimeRelayConfig() };
    } catch {
      /* fall through to the default */
    }
  }
  const config = buildTimeRelayConfig();
  return { config, specs: parseRelayConfig(config), isOverride: false };
}
