import { DATA_CHANNEL_ID, DATA_CHANNEL_LABEL, type ControlMessage, type PathInfo } from './protocol';
import { describePath } from './stats';

/** Groups trickled ICE candidates so each relay message carries several. */
export class CandidateBatcher {
  private pending: RTCIceCandidateInit[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly flush: (batch: RTCIceCandidateInit[]) => void,
    private readonly delayMs = 60,
  ) {}

  add(candidate: RTCIceCandidate): void {
    this.pending.push(candidate.toJSON());
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flushNow();
    }, this.delayMs);
  }

  flushNow(): void {
    if (this.pending.length === 0) return;
    const batch = this.pending;
    this.pending = [];
    this.flush(batch);
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.pending = [];
  }
}

export interface ParsedCandidate {
  address: string;
  port: number;
  protocol: string;
  type: string;
}

/** Parses `candidate:<foundation> <component> <protocol> <priority> <address> <port> typ <type> …`. */
export function parseCandidate(line: string | null | undefined): ParsedCandidate | null {
  if (!line) return null;
  const match = /^(?:a=)?candidate:\S+ \d+ (\S+) \d+ (\S+) (\d+) typ (\S+)/i.exec(line.trim());
  if (!match) return null;
  return { protocol: match[1]!.toLowerCase(), address: match[2]!, port: Number(match[3]), type: match[4]!.toLowerCase() };
}

/**
 * Remembers the ICE candidates both sides exchanged.
 *
 * Safari blanks the address of host and peer-reflexive candidates in getStats(),
 * so the stats alone cannot say whether the link is a home LAN, an iPhone
 * hotspot or a self-assigned cable link. The candidate lines themselves still
 * carry the addresses a device chose to share; matching them to the selected
 * pair by port recovers that information without guessing.
 */
export class CandidateBook {
  private local: ParsedCandidate[] = [];
  private remote: ParsedCandidate[] = [];

  clear(): void {
    this.local = [];
    this.remote = [];
  }

  addLocal(line: string | null | undefined): void {
    const parsed = parseCandidate(line);
    if (parsed) this.local.push(parsed);
  }

  addRemote(line: string | null | undefined): void {
    const parsed = parseCandidate(line);
    if (parsed) this.remote.push(parsed);
  }

  /** Addresses this device offered as host candidates (never mDNS names). */
  localHostAddresses(): string[] {
    const seen = new Set<string>();
    for (const c of this.local) if (c.type === 'host' && !c.address.endsWith('.local')) seen.add(c.address);
    return [...seen];
  }

  refine(path: PathInfo | null): PathInfo | null {
    if (!path) return null;
    const find = (list: ParsedCandidate[], port: number | null | undefined, type: string | null) => {
      if (port == null) return null;
      const hit =
        list.find((c) => c.port === port && c.type === type && (!path.protocol || c.protocol === path.protocol)) ??
        list.find((c) => c.port === port);
      return hit && !hit.address.endsWith('.local') ? hit.address : null;
    };
    const localAddress = path.localAddress ?? find(this.local, path.localPort, path.localType);
    const remoteAddress = path.remoteAddress ?? find(this.remote, path.remotePort, path.remoteType);
    if (localAddress === path.localAddress && remoteAddress === path.remoteAddress) return path;
    return {
      ...path,
      localAddress,
      remoteAddress,
      kind: describePath(path.localType, path.remoteType, localAddress, remoteAddress),
    };
  }
}

/**
 * Both peers create the same pre-negotiated channel, so it needs no in-band
 * handshake and exists the moment the transport is up.
 */
export function createControlChannel(pc: RTCPeerConnection): RTCDataChannel {
  return pc.createDataChannel(DATA_CHANNEL_LABEL, { negotiated: true, id: DATA_CHANNEL_ID, ordered: true });
}

export function sendControl(channel: RTCDataChannel | null, message: ControlMessage): boolean {
  if (!channel || channel.readyState !== 'open') return false;
  try {
    channel.send(JSON.stringify(message));
    return true;
  } catch {
    return false;
  }
}

export function parseControl(data: unknown): ControlMessage | null {
  if (typeof data !== 'string') return null;
  try {
    const parsed = JSON.parse(data) as ControlMessage;
    return parsed && typeof parsed === 'object' && typeof parsed.t === 'string' ? parsed : null;
  } catch {
    return null;
  }
}

export function isConnected(pc: RTCPeerConnection | null): boolean {
  if (!pc) return false;
  return pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed';
}

/** Quietly closes a peer connection and detaches its handlers. */
export function closePeerConnection(pc: RTCPeerConnection | null): void {
  if (!pc) return;
  pc.onicecandidate = null;
  pc.oniceconnectionstatechange = null;
  pc.onconnectionstatechange = null;
  pc.onicecandidateerror = null;
  pc.ontrack = null;
  try {
    pc.close();
  } catch {
    /* already closed */
  }
}
