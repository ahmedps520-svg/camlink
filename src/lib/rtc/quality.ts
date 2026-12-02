import { codecBitrateFactor, codecFamily } from './codecs';
import type { CameraTelemetry, CodecFamily } from './protocol';
import type { ReceiverSample } from './stats';

// ---------- bitrate targets ----------

/** `max` is tuned for visually clean monitoring on a LAN; the others scale it down. */
export type BitrateMode = 'max' | 'high' | 'balanced' | `${number}`;

export const BITRATE_MODES: Array<{ id: BitrateMode; label: string; hint: string }> = [
  { id: 'max', label: 'Maximum', hint: 'Highest picture quality. Best on a strong 5 GHz or wired link.' },
  { id: 'high', label: 'High', hint: 'About 60% of maximum. Good for busy Wi-Fi.' },
  { id: 'balanced', label: 'Balanced', hint: 'About 35% of maximum. For weak links or internet paths.' },
];

const MODE_SCALE: Record<string, number> = { max: 1, high: 0.6, balanced: 0.35 };

/**
 * Ceiling handed to the encoder, in bits per second.
 *
 * WebRTC otherwise caps a single video stream at roughly 2.5 Mbit/s no matter
 * the resolution, which is why untuned WebRTC video looks soft. The figure here
 * is a bits-per-pixel budget: about 0.26 bit per pixel per frame for H.264 at
 * 30 fps (16 Mbit/s for 1080p30, 24 Mbit/s for 1080p60, about 48 Mbit/s for
 * 4K30), scaled down for more efficient codecs. It is a ceiling, not a demand:
 * congestion control still lowers the rate when the link cannot carry it, and
 * the app reports that openly.
 */
export function targetBitrate(
  width: number,
  height: number,
  fps: number,
  family: CodecFamily | null,
  mode: BitrateMode,
): number {
  const explicit = Number(mode);
  if (Number.isFinite(explicit) && explicit > 0) return Math.round(explicit * 1_000_000);

  const pixels = Math.max(1, width * height);
  const rate = Math.max(1, fps || 30);
  let bitsPerPixel = 0.26;
  // Doubling the frame rate does not double the information: consecutive frames are more alike.
  if (rate > 30) bitsPerPixel *= 0.75 + 0.25 * (30 / rate);
  // Very large frames carry more redundancy per pixel.
  if (pixels > 2560 * 1440) bitsPerPixel *= 0.75;
  let bps = pixels * rate * bitsPerPixel * codecBitrateFactor(family);
  bps *= MODE_SCALE[mode] ?? 1;
  return Math.round(Math.min(80_000_000, Math.max(1_500_000, bps)));
}

/** Where congestion control starts. High enough to look right at once, capped so a weak link recovers fast. */
export function startBitrate(target: number): number {
  return Math.round(Math.min(12_000_000, Math.max(1_000_000, target * 0.6)));
}

// ---------- link quality ----------

export interface LinkQuality {
  /** 0..100. */
  score: number;
  /** 0..4, for the signal-bar glyph. */
  bars: 0 | 1 | 2 | 3 | 4;
  label: 'Excellent' | 'Good' | 'Fair' | 'Poor' | 'No signal';
  /** The measurement that costs the most points, or null when everything is fine. */
  worst: string | null;
}

export interface QualityInput {
  connected: boolean;
  lossPct: number | null;
  rttMs: number | null;
  jitterMs: number | null;
  /** Frames decoded per second versus frames the camera sent per second. */
  fps: number | null;
  expectedFps: number | null;
  recentFreeze: boolean;
  bitrate: number | null;
  targetBitrate: number | null;
  limitation: string | null;
  relayed: boolean;
}

/**
 * Collapses the measured link health into one indicator. Every deduction is
 * tied to something the user can act on, and `worst` names the largest one.
 */
export function scoreLink(input: QualityInput): LinkQuality {
  if (!input.connected) return { score: 0, bars: 0, label: 'No signal', worst: 'Not connected' };

  const deductions: Array<[number, string]> = [];
  const loss = input.lossPct ?? 0;
  if (loss >= 8) deductions.push([65, `Packet loss ${loss.toFixed(1)}%`]);
  else if (loss >= 3) deductions.push([40, `Packet loss ${loss.toFixed(1)}%`]);
  else if (loss >= 1) deductions.push([20, `Packet loss ${loss.toFixed(1)}%`]);
  else if (loss >= 0.3) deductions.push([8, `Packet loss ${loss.toFixed(1)}%`]);

  const rtt = input.rttMs ?? 0;
  if (rtt >= 400) deductions.push([45, `Round trip ${Math.round(rtt)} ms`]);
  else if (rtt >= 200) deductions.push([28, `Round trip ${Math.round(rtt)} ms`]);
  else if (rtt >= 80) deductions.push([12, `Round trip ${Math.round(rtt)} ms`]);
  else if (rtt >= 30) deductions.push([4, `Round trip ${Math.round(rtt)} ms`]);

  const jitter = input.jitterMs ?? 0;
  if (jitter >= 60) deductions.push([30, `Jitter ${Math.round(jitter)} ms`]);
  else if (jitter >= 30) deductions.push([16, `Jitter ${Math.round(jitter)} ms`]);
  else if (jitter >= 12) deductions.push([6, `Jitter ${Math.round(jitter)} ms`]);

  if (input.recentFreeze) deductions.push([30, 'Picture froze']);

  if (input.fps != null && input.expectedFps != null && input.expectedFps > 0) {
    const ratio = input.fps / input.expectedFps;
    if (ratio < 0.5) deductions.push([35, `Only ${Math.round(input.fps)} of ${Math.round(input.expectedFps)} fps arriving`]);
    else if (ratio < 0.8) deductions.push([15, `Only ${Math.round(input.fps)} of ${Math.round(input.expectedFps)} fps arriving`]);
  }

  if (input.limitation === 'bandwidth' && input.bitrate != null && input.targetBitrate) {
    const ratio = input.bitrate / input.targetBitrate;
    if (ratio < 0.25) deductions.push([30, 'Bitrate limited by the network']);
    else if (ratio < 0.5) deductions.push([15, 'Bitrate limited by the network']);
  }

  if (input.relayed) deductions.push([10, 'Relayed through TURN']);

  const total = deductions.reduce((sum, [points]) => sum + points, 0);
  const score = Math.max(0, 100 - total);
  const worst = deductions.sort((a, b) => b[0] - a[0])[0]?.[1] ?? null;
  const bars: LinkQuality['bars'] = score >= 85 ? 4 : score >= 65 ? 3 : score >= 40 ? 2 : 1;
  const label: LinkQuality['label'] = score >= 85 ? 'Excellent' : score >= 65 ? 'Good' : score >= 40 ? 'Fair' : 'Poor';
  return { score, bars, label, worst };
}

// ---------- latency ----------

export type LatencyMethod = 'measured' | 'estimated';

export interface LatencyBreakdown {
  /** Capture-to-display pipeline latency in milliseconds. */
  totalMs: number;
  method: LatencyMethod;
  encodeMs: number | null;
  networkMs: number | null;
  bufferMs: number | null;
  decodeMs: number | null;
}

/**
 * Glass-to-glass latency cannot be read directly by a web page, so this reports
 * the best available figure and says which kind it is:
 *
 *  - `measured`: the browser stamped each displayed frame with its capture time
 *    (requestVideoFrameCallback `captureTime`, derived from RTCP sender reports).
 *    Covers encode, network, jitter buffer, decode and render queueing.
 *  - `estimated`: sum of the components that are measured individually —
 *    encode time (reported by the camera), one-way network delay (half the
 *    round trip), jitter-buffer wait and decode time.
 *
 * Neither figure includes the camera sensor's own readout delay or the
 * display's refresh, which add roughly one frame each.
 */
export function estimateLatency(
  receiver: ReceiverSample | null,
  camera: CameraTelemetry | null,
  measuredMs: number | null,
): LatencyBreakdown | null {
  const encodeMs = camera?.encodeMs ?? null;
  const rtt = receiver?.rttMs ?? camera?.rttMs ?? null;
  const networkMs = rtt == null ? null : rtt / 2;
  const bufferMs = receiver?.jitterBufferMs ?? null;
  const decodeMs = receiver?.decodeMs ?? null;

  if (measuredMs != null && measuredMs > 0 && measuredMs < 10_000) {
    return { totalMs: measuredMs, method: 'measured', encodeMs, networkMs, bufferMs, decodeMs };
  }
  // At minimum the network delay and the buffer must be known for the sum to mean anything.
  if (networkMs == null || bufferMs == null) return null;
  const totalMs = (encodeMs ?? 0) + networkMs + bufferMs + (decodeMs ?? 0);
  return { totalMs, method: 'estimated', encodeMs, networkMs, bufferMs, decodeMs };
}

/** Rolling median, used to steady the per-frame latency readings. */
export class RollingMedian {
  private readonly values: number[] = [];

  constructor(private readonly size = 45) {}

  push(value: number): void {
    this.values.push(value);
    if (this.values.length > this.size) this.values.shift();
  }

  clear(): void {
    this.values.length = 0;
  }

  get count(): number {
    return this.values.length;
  }

  median(): number | null {
    if (this.values.length === 0) return null;
    const sorted = [...this.values].sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  }
}

// ---------- alerts ----------

export interface LinkAlert {
  id: string;
  level: 'info' | 'warn' | 'bad';
  text: string;
}

function sameFrame(a: { w: number; h: number }, b: { w: number; h: number }): boolean {
  return Math.max(a.w, a.h) === Math.max(b.w, b.h) && Math.min(a.w, a.h) === Math.min(b.w, b.h);
}

function limitationText(reason: string | null): string {
  if (reason === 'cpu') return 'the phone’s encoder cannot keep up';
  if (reason === 'bandwidth') return 'the network cannot carry more';
  return 'the encoder reduced it';
}

/**
 * Quality is never lowered silently. Whenever what arrives differs from what
 * was asked for, this produces a plain-language explanation with the real numbers.
 */
export function buildAlerts(camera: CameraTelemetry | null, receiver: ReceiverSample | null): LinkAlert[] {
  const alerts: LinkAlert[] = [];
  if (!camera) return alerts;

  if (!camera.visible) {
    alerts.push({
      id: 'background',
      level: 'bad',
      text: 'CAMLINK is in the background on the camera. iOS pauses the camera until the app is in front again.',
    });
  } else if (camera.interrupted) {
    alerts.push({ id: 'interrupted', level: 'bad', text: 'The camera was interrupted by the system (call, Siri or another app).' });
  }

  if (camera.modeNotice) alerts.push({ id: 'mode', level: 'warn', text: camera.modeNotice });

  if (camera.capture && camera.sent && camera.sent.w > 0 && !sameFrame(camera.capture, camera.sent)) {
    alerts.push({
      id: 'downscale',
      level: 'warn',
      text: `Sending ${camera.sent.w}×${camera.sent.h} instead of the captured ${camera.capture.w}×${camera.capture.h}: ${limitationText(camera.limitation)}.`,
    });
  }

  const captureFps = camera.capture?.fps ?? null;
  const sentFps = camera.sent?.fps ?? null;
  if (captureFps && sentFps != null && sentFps > 0 && sentFps < captureFps * 0.8) {
    alerts.push({
      id: 'fps',
      level: 'warn',
      text: `Sending ${Math.round(sentFps)} fps of the ${Math.round(captureFps)} fps captured: ${limitationText(camera.limitation)}.`,
    });
  }

  if (
    camera.limitation === 'bandwidth' &&
    camera.bitrate != null &&
    camera.maxBitrate != null &&
    camera.bitrate < camera.maxBitrate * 0.5
  ) {
    alerts.push({
      id: 'bitrate',
      level: 'warn',
      text: `Bitrate held to ${(camera.bitrate / 1e6).toFixed(1)} of ${(camera.maxBitrate / 1e6).toFixed(0)} Mb/s by the network. Picture detail is reduced.`,
    });
  }

  const loss = receiver?.lossPct ?? 0;
  if (loss >= 2) {
    alerts.push({
      id: 'loss',
      level: loss >= 6 ? 'bad' : 'warn',
      text: `Packet loss ${loss.toFixed(1)}%. Move closer to the router, use 5 GHz, or connect by cable.`,
    });
  }

  const path = receiver?.path ?? camera.path;
  if (path?.kind === 'relay') {
    alerts.push({ id: 'relay', level: 'info', text: 'Video is relayed through a TURN server. Expect more delay than on a direct link.' });
  } else if (path?.kind === 'internet') {
    alerts.push({ id: 'wan', level: 'info', text: 'The devices are connected across the internet, not a shared local network.' });
  }

  const order = { bad: 0, warn: 1, info: 2 } as const;
  return alerts.sort((a, b) => order[a.level] - order[b.level]);
}

export function familyOfMime(mime: string | null): CodecFamily | null {
  return codecFamily(mime);
}
