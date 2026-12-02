export interface BitrateHints {
  /** Bitrate the congestion controller starts from, kbit/s. */
  startKbps?: number;
  /** Ceiling, kbit/s. */
  maxKbps?: number;
}

const AUX_CODEC_NAMES = new Set(['rtx', 'red', 'ulpfec', 'flexfec-03']);

/**
 * Adds libwebrtc bitrate hints to every video codec of an SDP.
 *
 * Without a hint libwebrtc starts every stream at about 300 kbit/s and ramps up
 * over several seconds, so the first seconds of a session look soft even on a
 * perfect LAN. `x-google-start-bitrate` moves the starting point; the congestion
 * controller still backs off immediately if the network cannot carry it.
 * The camera applies this to the *remote* description, which is where the
 * sender reads codec parameters from. Engines that do not know the parameters
 * ignore them.
 */
export function addVideoBitrateHints(sdp: string, hints: BitrateHints): string {
  const params: string[] = [];
  if (hints.startKbps && hints.startKbps > 0) params.push(`x-google-start-bitrate=${Math.round(hints.startKbps)}`);
  if (hints.maxKbps && hints.maxKbps > 0) params.push(`x-google-max-bitrate=${Math.round(hints.maxKbps)}`);
  if (params.length === 0) return sdp;

  const eol = sdp.includes('\r\n') ? '\r\n' : '\n';
  const lines = sdp.split(/\r?\n/);
  const out: string[] = [];
  let inVideo = false;
  let sectionStart = 0;

  const flushSection = (end: number) => {
    const section = lines.slice(sectionStart, end);
    if (!inVideo) {
      out.push(...section);
      return;
    }
    const mediaPayloads = new Set<string>();
    for (const line of section) {
      const match = /^a=rtpmap:(\d+) ([^/]+)\//.exec(line);
      if (match && !AUX_CODEC_NAMES.has(match[2]!.toLowerCase())) mediaPayloads.add(match[1]!);
    }
    const hasFmtp = new Set<string>();
    for (const line of section) {
      const match = /^a=fmtp:(\d+) /.exec(line);
      if (match) hasFmtp.add(match[1]!);
    }
    for (const line of section) {
      const fmtp = /^a=fmtp:(\d+) (.*)$/.exec(line);
      if (fmtp && mediaPayloads.has(fmtp[1]!)) {
        const kept = fmtp[2]!
          .split(';')
          .map((p) => p.trim())
          .filter((p) => p && !/^x-google-(start|max)-bitrate=/.test(p));
        out.push(`a=fmtp:${fmtp[1]} ${[...kept, ...params].join(';')}`);
        continue;
      }
      out.push(line);
      const rtpmap = /^a=rtpmap:(\d+) /.exec(line);
      if (rtpmap && mediaPayloads.has(rtpmap[1]!) && !hasFmtp.has(rtpmap[1]!)) {
        out.push(`a=fmtp:${rtpmap[1]} ${params.join(';')}`);
      }
    }
  };

  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.startsWith('m=')) {
      flushSection(i);
      sectionStart = i;
      inVideo = lines[i]!.startsWith('m=video');
    }
  }
  flushSection(lines.length);
  return out.join(eol);
}

export interface SdpCodec {
  payloadType: string;
  name: string;
  fmtp: string | null;
}

/** Video codecs of an SDP in preference order (the order of the m= line), without RTX/RED/FEC. */
export function listVideoCodecs(sdp: string): SdpCodec[] {
  const lines = sdp.split(/\r?\n/);
  let order: string[] = [];
  const names = new Map<string, string>();
  const fmtps = new Map<string, string>();
  let inVideo = false;
  for (const line of lines) {
    if (line.startsWith('m=')) {
      inVideo = line.startsWith('m=video');
      if (inVideo) order = line.split(' ').slice(3);
      continue;
    }
    if (!inVideo) continue;
    const rtpmap = /^a=rtpmap:(\d+) ([^/]+)\//.exec(line);
    if (rtpmap) names.set(rtpmap[1]!, rtpmap[2]!);
    const fmtp = /^a=fmtp:(\d+) (.*)$/.exec(line);
    if (fmtp) fmtps.set(fmtp[1]!, fmtp[2]!);
  }
  const out: SdpCodec[] = [];
  for (const pt of order) {
    const name = names.get(pt);
    if (!name || AUX_CODEC_NAMES.has(name.toLowerCase())) continue;
    out.push({ payloadType: pt, name, fmtp: fmtps.get(pt) ?? null });
  }
  return out;
}

/** Counts ICE candidates of each type inside an SDP (used only for diagnostics). */
export function countCandidates(sdp: string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const match of sdp.matchAll(/^a=candidate:.* typ (\w+)/gm)) {
    counts[match[1]!] = (counts[match[1]!] ?? 0) + 1;
  }
  return counts;
}
