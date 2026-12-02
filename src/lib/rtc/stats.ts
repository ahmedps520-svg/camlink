import type { PathInfo, QualityLimitation } from './protocol';

/**
 * getStats() readers. Field availability differs between engines (Safari omits
 * several), so every access is defensive and every derived value may be null.
 * Nothing here is estimated or smoothed beyond a per-interval delta: the HUD
 * shows what the browser measured.
 */

// biome-ignore lint: RTCStats dictionaries are not fully typed across engines.
type Raw = Record<string, any>;

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function bool(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

function rate(now: number | null, before: number | null | undefined, seconds: number): number | null {
  if (now == null || before == null || seconds <= 0) return null;
  const delta = now - before;
  return delta >= 0 ? delta / seconds : null;
}

/** Average of an accumulating (sum, count) pair over the last interval. */
function intervalAverage(
  sumNow: number | null,
  sumBefore: number | null | undefined,
  countNow: number | null,
  countBefore: number | null | undefined,
): number | null {
  if (sumNow == null || countNow == null) return null;
  if (sumBefore == null || countBefore == null) return countNow > 0 ? sumNow / countNow : null;
  const count = countNow - countBefore;
  if (count <= 0) return null;
  return (sumNow - sumBefore) / count;
}

function collect(report: RTCStatsReport): Raw[] {
  const out: Raw[] = [];
  report.forEach((entry) => out.push(entry as Raw));
  return out;
}

function isVideo(entry: Raw): boolean {
  return entry.kind === 'video' || entry.mediaType === 'video';
}

// ---------- network path ----------

export type AddressClass = 'private' | 'hotspot' | 'linklocal' | 'cgnat' | 'public' | 'mdns' | 'unknown';

/**
 * Classifies an address by range. This is the only honest statement a web page
 * can make about the link: browsers do not reveal whether an interface is
 * Wi-Fi, Ethernet or USB.
 */
export function classifyAddress(address: string | null | undefined): AddressClass {
  if (!address) return 'unknown';
  const a = address.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (a.endsWith('.local')) return 'mdns';
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(a);
  if (v4) {
    const [o1, o2, o3, o4] = v4.slice(1).map(Number) as [number, number, number, number];
    // iOS Personal Hotspot always hands out 172.20.10.0/28 (Wi-Fi, Bluetooth and USB alike).
    if (o1 === 172 && o2 === 20 && o3 === 10 && o4 < 16) return 'hotspot';
    if (o1 === 10) return 'private';
    if (o1 === 172 && o2 >= 16 && o2 <= 31) return 'private';
    if (o1 === 192 && o2 === 168) return 'private';
    // Self-assigned: no DHCP server on the link, e.g. two devices joined by one Ethernet cable.
    if (o1 === 169 && o2 === 254) return 'linklocal';
    if (o1 === 100 && o2 >= 64 && o2 <= 127) return 'cgnat';
    return 'public';
  }
  if (a.includes(':')) {
    if (/^fe[89ab]/.test(a)) return 'linklocal';
    if (/^f[cd]/.test(a)) return 'private';
    return 'public';
  }
  return 'unknown';
}

function candidateAddress(candidate: Raw | undefined): string | null {
  if (!candidate) return null;
  return str(candidate.address) ?? str(candidate.ip) ?? null;
}

/** True when two addresses are on the same IPv4 /24 or IPv6 /64, i.e. plausibly the same network segment. */
export function sameSegment(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  const x = a.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const y = b.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (x.includes('.') && y.includes('.') && !x.includes(':') && !y.includes(':')) {
    return x.split('.').slice(0, 3).join('.') === y.split('.').slice(0, 3).join('.');
  }
  if (x.includes(':') && y.includes(':')) {
    const prefix = (addr: string): string | null => {
      const halves = addr.split('%')[0]!.split('::');
      if (halves.length > 2) return null;
      const head = halves[0] ? halves[0].split(':') : [];
      const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
      const missing = 8 - head.length - tail.length;
      if (halves.length === 1 ? head.length !== 8 : missing < 0) return null;
      const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...tail];
      return groups
        .slice(0, 4)
        .map((g) => parseInt(g || '0', 16).toString(16))
        .join(':');
    };
    const px = prefix(x);
    return px !== null && px === prefix(y);
  }
  return false;
}

/**
 * Describes the path from what the selected candidate pair proves:
 *  - a relay candidate means TURN
 *  - a server-reflexive candidate means the packets cross a NAT, i.e. an internet path
 *  - otherwise the link is direct, and the addresses (where the browser reveals
 *    them) say what kind of network it is
 * When the addresses are hidden the answer is simply "direct": no guessing.
 */
export function describePath(
  localType: string | null,
  remoteType: string | null,
  localAddress: string | null,
  remoteAddress: string | null,
): PathInfo['kind'] {
  if (localType === 'relay' || remoteType === 'relay') return 'relay';
  if (!localType && !remoteType) return 'unknown';
  if (localType === 'srflx' || remoteType === 'srflx') return 'internet';

  const local = classifyAddress(localAddress);
  const remote = classifyAddress(remoteAddress);
  const known = [local, remote].filter((c) => c !== 'unknown' && c !== 'mdns');
  if (known.includes('hotspot')) return 'hotspot';
  if (known.includes('linklocal')) return 'linklocal';
  if (known.length === 0) return 'unknown';
  if (known.every((c) => c === 'private')) return 'lan';
  if (known.length === 2) return sameSegment(localAddress, remoteAddress) ? 'lan' : 'internet';
  // One public address and one hidden one: direct, but not provably local.
  return 'unknown';
}

function selectedPair(entries: Raw[], byId: Map<string, Raw>): Raw | null {
  const transport = entries.find((e) => e.type === 'transport' && str(e.selectedCandidatePairId));
  if (transport) {
    const pair = byId.get(transport.selectedCandidatePairId as string);
    if (pair) return pair;
  }
  const pairs = entries.filter((e) => e.type === 'candidate-pair');
  return (
    pairs.find((p) => p.selected === true) ??
    pairs.find((p) => p.nominated === true && p.state === 'succeeded') ??
    pairs.find((p) => p.state === 'succeeded') ??
    null
  );
}

function readPath(pair: Raw | null, byId: Map<string, Raw>): PathInfo | null {
  if (!pair) return null;
  const local = byId.get(pair.localCandidateId as string);
  const remote = byId.get(pair.remoteCandidateId as string);
  const localType = str(local?.candidateType);
  const remoteType = str(remote?.candidateType);
  const localAddress = candidateAddress(local);
  const remoteAddress = candidateAddress(remote);
  return {
    kind: describePath(localType, remoteType, localAddress, remoteAddress),
    localType,
    remoteType,
    protocol: str(local?.protocol) ?? str(remote?.protocol),
    relayProtocol: str(local?.relayProtocol),
    localAddress,
    remoteAddress,
    localPort: num(local?.port),
    remotePort: num(remote?.port),
  };
}

export function pathLabel(path: PathInfo | null): string {
  if (!path) return '—';
  switch (path.kind) {
    case 'lan':
      return 'Direct · LAN';
    case 'hotspot':
      return 'Direct · Hotspot';
    case 'linklocal':
      return 'Direct · Link-local';
    case 'internet':
      return 'Direct · Internet';
    case 'relay':
      return `Relayed · TURN${path.relayProtocol ? `/${path.relayProtocol}` : ''}`;
    default:
      return 'Direct · peer to peer';
  }
}

export function pathShortLabel(path: PathInfo | null): string {
  if (!path) return '—';
  switch (path.kind) {
    case 'lan':
      return 'LAN';
    case 'hotspot':
      return 'HOTSPOT';
    case 'linklocal':
      return 'LINK-LOCAL';
    case 'internet':
      return 'WAN';
    case 'relay':
      return 'RELAY';
    default:
      return 'DIRECT';
  }
}

// ---------- sender (camera) ----------

export interface SenderSample {
  at: number;
  /** Bits per second leaving the camera for this video stream. */
  bitrate: number | null;
  targetBitrate: number | null;
  width: number | null;
  height: number | null;
  /** Frames per second actually encoded. */
  fps: number | null;
  captureWidth: number | null;
  captureHeight: number | null;
  captureFps: number | null;
  framesEncoded: number | null;
  keyFramesEncoded: number | null;
  /** Milliseconds the encoder spent per frame during the last interval. */
  encodeMs: number | null;
  limitation: QualityLimitation | null;
  codecMime: string | null;
  codecFmtp: string | null;
  encoder: string | null;
  hardware: boolean | null;
  nackCount: number | null;
  pliCount: number | null;
  rttMs: number | null;
  /** Loss reported back by the receiver, 0..100. */
  lossPct: number | null;
  availableBitrate: number | null;
  path: PathInfo | null;
}

interface SenderPrev {
  at: number;
  bytes: number | null;
  frames: number | null;
  encodeTime: number | null;
}

export class SenderStatsReader {
  private prev: SenderPrev | null = null;

  reset(): void {
    this.prev = null;
  }

  async read(pc: RTCPeerConnection): Promise<SenderSample | null> {
    let report: RTCStatsReport;
    try {
      report = await pc.getStats();
    } catch {
      return null;
    }
    const entries = collect(report);
    const byId = new Map(entries.map((e) => [e.id as string, e]));

    const outbound = entries
      .filter((e) => e.type === 'outbound-rtp' && isVideo(e))
      .sort((a, b) => (num(b.bytesSent) ?? 0) - (num(a.bytesSent) ?? 0))[0];
    const pair = selectedPair(entries, byId);
    const at = num(outbound?.timestamp) ?? performance.now();
    if (!outbound) {
      return { ...EMPTY_SENDER, at, path: readPath(pair, byId), rttMs: pairRtt(pair) };
    }

    const remoteInbound = entries.find(
      (e) => e.type === 'remote-inbound-rtp' && isVideo(e) && (e.localId === outbound.id || e.ssrc === outbound.ssrc),
    );
    const source = byId.get(outbound.mediaSourceId as string) ?? entries.find((e) => e.type === 'media-source' && isVideo(e));
    const codec = byId.get(outbound.codecId as string);

    const bytes = num(outbound.bytesSent);
    const frames = num(outbound.framesEncoded);
    const encodeTime = num(outbound.totalEncodeTime);
    const seconds = this.prev ? (at - this.prev.at) / 1000 : 0;

    const byteRate = rate(bytes, this.prev?.bytes, seconds);
    const encodeSeconds = intervalAverage(encodeTime, this.prev?.encodeTime, frames, this.prev?.frames);
    const measuredFps = rate(frames, this.prev?.frames, seconds);
    const fractionLost = num(remoteInbound?.fractionLost);
    const limitation = str(outbound.qualityLimitationReason) as QualityLimitation | null;

    this.prev = { at, bytes, frames, encodeTime };

    return {
      at,
      bitrate: byteRate == null ? null : byteRate * 8,
      targetBitrate: num(outbound.targetBitrate),
      width: num(outbound.frameWidth),
      height: num(outbound.frameHeight),
      fps: measuredFps ?? num(outbound.framesPerSecond),
      captureWidth: num(source?.width),
      captureHeight: num(source?.height),
      captureFps: num(source?.framesPerSecond),
      framesEncoded: frames,
      keyFramesEncoded: num(outbound.keyFramesEncoded),
      encodeMs: encodeSeconds == null ? null : encodeSeconds * 1000,
      limitation,
      codecMime: str(codec?.mimeType),
      codecFmtp: str(codec?.sdpFmtpLine),
      encoder: str(outbound.encoderImplementation),
      hardware: bool(outbound.powerEfficientEncoder),
      nackCount: num(outbound.nackCount),
      pliCount: num(outbound.pliCount),
      rttMs: pairRtt(pair) ?? (num(remoteInbound?.roundTripTime) == null ? null : num(remoteInbound?.roundTripTime)! * 1000),
      lossPct: fractionLost == null ? null : fractionLost * 100,
      availableBitrate: num(pair?.availableOutgoingBitrate),
      path: readPath(pair, byId),
    };
  }
}

function pairRtt(pair: Raw | null): number | null {
  const rtt = num(pair?.currentRoundTripTime);
  return rtt == null ? null : rtt * 1000;
}

const EMPTY_SENDER: SenderSample = {
  at: 0,
  bitrate: null,
  targetBitrate: null,
  width: null,
  height: null,
  fps: null,
  captureWidth: null,
  captureHeight: null,
  captureFps: null,
  framesEncoded: null,
  keyFramesEncoded: null,
  encodeMs: null,
  limitation: null,
  codecMime: null,
  codecFmtp: null,
  encoder: null,
  hardware: null,
  nackCount: null,
  pliCount: null,
  rttMs: null,
  lossPct: null,
  availableBitrate: null,
  path: null,
};

// ---------- receiver (monitor) ----------

export interface ReceiverSample {
  at: number;
  bitrate: number | null;
  width: number | null;
  height: number | null;
  /** Frames per second decoded during the last interval. */
  fps: number | null;
  framesDecoded: number | null;
  framesDropped: number | null;
  framesReceived: number | null;
  keyFramesDecoded: number | null;
  packetsLost: number | null;
  /** Packet loss during the last interval, 0..100. */
  lossPct: number | null;
  jitterMs: number | null;
  /** Average time frames waited in the jitter buffer during the last interval. */
  jitterBufferMs: number | null;
  decodeMs: number | null;
  /** Average receive-to-decoded time (jitter buffer + decode), when the browser reports it. */
  processingMs: number | null;
  freezeCount: number | null;
  totalFreezeSeconds: number | null;
  nackCount: number | null;
  pliCount: number | null;
  codecMime: string | null;
  codecFmtp: string | null;
  decoder: string | null;
  hardware: boolean | null;
  rttMs: number | null;
  path: PathInfo | null;
  /** Sender NTP time (ms) of the frame currently on screen, when the browser reports it. */
  estimatedPlayoutTimestamp: number | null;
}

interface ReceiverPrev {
  at: number;
  bytes: number | null;
  frames: number | null;
  lost: number | null;
  received: number | null;
  jitterBufferDelay: number | null;
  jitterBufferEmitted: number | null;
  decodeTime: number | null;
  processingDelay: number | null;
}

export class ReceiverStatsReader {
  private prev: ReceiverPrev | null = null;

  reset(): void {
    this.prev = null;
  }

  async read(pc: RTCPeerConnection): Promise<ReceiverSample | null> {
    let report: RTCStatsReport;
    try {
      report = await pc.getStats();
    } catch {
      return null;
    }
    const entries = collect(report);
    const byId = new Map(entries.map((e) => [e.id as string, e]));
    const inbound = entries
      .filter((e) => e.type === 'inbound-rtp' && isVideo(e))
      .sort((a, b) => (num(b.bytesReceived) ?? 0) - (num(a.bytesReceived) ?? 0))[0];
    const pair = selectedPair(entries, byId);
    const at = num(inbound?.timestamp) ?? performance.now();
    if (!inbound) return { ...EMPTY_RECEIVER, at, path: readPath(pair, byId), rttMs: pairRtt(pair) };

    const codec = byId.get(inbound.codecId as string);
    const bytes = num(inbound.bytesReceived);
    const frames = num(inbound.framesDecoded);
    const lost = num(inbound.packetsLost);
    const received = num(inbound.packetsReceived);
    const jitterBufferDelay = num(inbound.jitterBufferDelay);
    const jitterBufferEmitted = num(inbound.jitterBufferEmittedCount);
    const decodeTime = num(inbound.totalDecodeTime);
    const processingDelay = num(inbound.totalProcessingDelay);
    const seconds = this.prev ? (at - this.prev.at) / 1000 : 0;

    const byteRate = rate(bytes, this.prev?.bytes, seconds);
    const measuredFps = rate(frames, this.prev?.frames, seconds);

    let lossPct: number | null = null;
    if (this.prev && lost != null && received != null && this.prev.lost != null && this.prev.received != null) {
      const dLost = Math.max(0, lost - this.prev.lost);
      const dReceived = Math.max(0, received - this.prev.received);
      lossPct = dLost + dReceived > 0 ? (dLost / (dLost + dReceived)) * 100 : 0;
    }

    const jb = intervalAverage(jitterBufferDelay, this.prev?.jitterBufferDelay, jitterBufferEmitted, this.prev?.jitterBufferEmitted);
    const dec = intervalAverage(decodeTime, this.prev?.decodeTime, frames, this.prev?.frames);
    const proc = intervalAverage(processingDelay, this.prev?.processingDelay, frames, this.prev?.frames);
    const jitter = num(inbound.jitter);

    this.prev = { at, bytes, frames, lost, received, jitterBufferDelay, jitterBufferEmitted, decodeTime, processingDelay };

    return {
      at,
      bitrate: byteRate == null ? null : byteRate * 8,
      width: num(inbound.frameWidth),
      height: num(inbound.frameHeight),
      fps: measuredFps ?? num(inbound.framesPerSecond),
      framesDecoded: frames,
      framesDropped: num(inbound.framesDropped),
      framesReceived: num(inbound.framesReceived),
      keyFramesDecoded: num(inbound.keyFramesDecoded),
      packetsLost: lost,
      lossPct,
      jitterMs: jitter == null ? null : jitter * 1000,
      jitterBufferMs: jb == null ? null : jb * 1000,
      decodeMs: dec == null ? null : dec * 1000,
      processingMs: proc == null ? null : proc * 1000,
      freezeCount: num(inbound.freezeCount),
      totalFreezeSeconds: num(inbound.totalFreezesDuration),
      nackCount: num(inbound.nackCount),
      pliCount: num(inbound.pliCount),
      codecMime: str(codec?.mimeType),
      codecFmtp: str(codec?.sdpFmtpLine),
      decoder: str(inbound.decoderImplementation),
      hardware: bool(inbound.powerEfficientDecoder),
      rttMs: pairRtt(pair),
      path: readPath(pair, byId),
      estimatedPlayoutTimestamp: num(inbound.estimatedPlayoutTimestamp),
    };
  }
}

const EMPTY_RECEIVER: ReceiverSample = {
  at: 0,
  bitrate: null,
  width: null,
  height: null,
  fps: null,
  framesDecoded: null,
  framesDropped: null,
  framesReceived: null,
  keyFramesDecoded: null,
  packetsLost: null,
  lossPct: null,
  jitterMs: null,
  jitterBufferMs: null,
  decodeMs: null,
  processingMs: null,
  freezeCount: null,
  totalFreezeSeconds: null,
  nackCount: null,
  pliCount: null,
  codecMime: null,
  codecFmtp: null,
  decoder: null,
  hardware: null,
  rttMs: null,
  path: null,
  estimatedPlayoutTimestamp: null,
};
