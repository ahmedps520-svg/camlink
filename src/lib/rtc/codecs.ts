import type { CodecFamily } from './protocol';

const AUX_CODECS = new Set(['video/rtx', 'video/red', 'video/ulpfec', 'video/flexfec-03']);

export function codecFamily(mimeType: string | null | undefined): CodecFamily | null {
  switch ((mimeType ?? '').toLowerCase()) {
    case 'video/h265':
    case 'video/hevc':
      return 'H265';
    case 'video/h264':
      return 'H264';
    case 'video/vp9':
      return 'VP9';
    case 'video/av1':
    case 'video/av1x':
      return 'AV1';
    case 'video/vp8':
      return 'VP8';
    default:
      return null;
  }
}

function familiesOf(codecs: readonly { mimeType: string }[] | undefined): CodecFamily[] {
  const out: CodecFamily[] = [];
  for (const codec of codecs ?? []) {
    const family = codecFamily(codec.mimeType);
    if (family && !out.includes(family)) out.push(family);
  }
  return out;
}

/** Codec families this browser can encode, as reported by the browser itself. */
export function sendCodecFamilies(): CodecFamily[] {
  try {
    return familiesOf(RTCRtpSender.getCapabilities?.('video')?.codecs);
  } catch {
    return [];
  }
}

/** Codec families this browser can decode, as reported by the browser itself. */
export function receiveCodecFamilies(): CodecFamily[] {
  try {
    return familiesOf(RTCRtpReceiver.getCapabilities?.('video')?.codecs);
  } catch {
    return [];
  }
}

/**
 * Default ranking when the user leaves the codec on "Auto".
 *
 * H.264 first: every iPhone and iPad encodes and decodes it in hardware, and it
 * is by far the most exercised WebRTC path in Safari. Above 1080p, HEVC is
 * preferred when both ends offer it, because it holds 4K detail at a bitrate
 * Wi-Fi can actually carry. VP9/AV1/VP8 are fallbacks: on Apple devices they
 * are encoded in software, which costs frame rate, battery and heat.
 */
export function autoCodecOrder(longEdge: number): CodecFamily[] {
  return longEdge > 1920 ? ['H265', 'H264', 'VP9', 'AV1', 'VP8'] : ['H264', 'H265', 'VP9', 'AV1', 'VP8'];
}

/** The camera's codec ranking: the user's choice first, then the automatic order, limited to what it can encode. */
export function cameraCodecPreference(
  choice: CodecFamily | 'auto',
  longEdge: number,
  available: CodecFamily[] = sendCodecFamilies(),
): CodecFamily[] {
  const base = autoCodecOrder(longEdge);
  const ranked = choice === 'auto' ? base : [choice, ...base.filter((f) => f !== choice)];
  const usable = ranked.filter((f) => available.includes(f));
  return usable.length > 0 ? usable : ranked;
}

/** Lower is better. High profile compresses noticeably better than Baseline at equal bitrate. */
function h264Rank(fmtp: string | undefined): number {
  const line = (fmtp ?? '').toLowerCase();
  const profile = /profile-level-id=([0-9a-f]{6})/.exec(line)?.[1] ?? '';
  const idc = profile.slice(0, 2);
  const constraints = profile.slice(2, 4);
  let rank: number;
  if (idc === '64') rank = constraints === '00' ? 0 : 1;
  else if (idc === '4d') rank = 2;
  else if (idc === '42') rank = constraints === 'e0' ? 3 : 4;
  else rank = 5;
  // packetization-mode=1 (fragmentation units) is required for large frames.
  if (!/packetization-mode=1/.test(line)) rank += 10;
  return rank;
}

function withinFamilyRank(family: CodecFamily, fmtp: string | undefined): number {
  if (family === 'H264') return h264Rank(fmtp);
  // 8-bit 4:2:0 profiles first; the camera delivers 8-bit frames.
  if (family === 'VP9') return /profile-id=0/.test(fmtp ?? 'profile-id=0') ? 0 : 1;
  if (family === 'H265') return /profile-id=1/.test(fmtp ?? 'profile-id=1') ? 0 : 1;
  return 0;
}

/**
 * Orders the monitor's receive codecs so the first entry is the codec the
 * camera should send. Per the WebRTC spec the sender uses the first codec of
 * the negotiated list, so this is what actually selects the codec.
 * Families the camera cannot encode are dropped; RTX/RED/FEC are kept.
 */
export function orderReceiveCodecs<T extends { mimeType: string; sdpFmtpLine?: string }>(
  capabilities: readonly T[],
  cameraPreference: readonly CodecFamily[],
): T[] {
  const media: Array<{ codec: T; family: CodecFamily; index: number }> = [];
  const aux: T[] = [];
  capabilities.forEach((codec, index) => {
    const family = codecFamily(codec.mimeType);
    if (family) media.push({ codec, family, index });
    else if (AUX_CODECS.has(codec.mimeType.toLowerCase())) aux.push(codec);
  });
  const usable = media.filter((m) => cameraPreference.includes(m.family));
  if (usable.length === 0) return [...capabilities];
  usable.sort(
    (a, b) =>
      cameraPreference.indexOf(a.family) - cameraPreference.indexOf(b.family) ||
      withinFamilyRank(a.family, a.codec.sdpFmtpLine) - withinFamilyRank(b.family, b.codec.sdpFmtpLine) ||
      a.index - b.index,
  );
  return [...usable.map((m) => m.codec), ...aux];
}

/** Short display name, e.g. "H.264 High", "HEVC", "VP9". */
export function describeCodec(mimeType: string | null | undefined, fmtp?: string | null): string {
  const family = codecFamily(mimeType);
  if (!family) return mimeType ? mimeType.replace(/^video\//i, '') : '—';
  if (family === 'H264') {
    const profile = /profile-level-id=([0-9a-f]{2})([0-9a-f]{2})/i.exec(fmtp ?? '');
    const idc = profile?.[1]?.toLowerCase();
    if (idc === '64') return 'H.264 High';
    if (idc === '4d') return 'H.264 Main';
    if (idc === '42') return 'H.264 Baseline';
    return 'H.264';
  }
  if (family === 'H265') return 'HEVC';
  return family;
}

export function familyLabel(family: CodecFamily | 'auto'): string {
  if (family === 'auto') return 'Auto';
  if (family === 'H264') return 'H.264';
  if (family === 'H265') return 'HEVC';
  return family;
}

/** Relative efficiency versus H.264: how much bitrate a codec needs for similar quality. */
export function codecBitrateFactor(family: CodecFamily | null): number {
  switch (family) {
    case 'H265':
    case 'VP9':
      return 0.65;
    case 'AV1':
      return 0.55;
    case 'VP8':
      return 1.1;
    default:
      return 1;
  }
}
