import { describe, expect, it } from 'vitest';
import { autoCodecOrder, cameraCodecPreference, codecFamily, describeCodec, orderReceiveCodecs } from '../../src/lib/rtc/codecs';
import { CandidateBook, parseCandidate } from '../../src/lib/rtc/peerUtils';
import { buildAlerts, estimateLatency, RollingMedian, scoreLink, startBitrate, targetBitrate } from '../../src/lib/rtc/quality';
import { addVideoBitrateHints, countCandidates, listVideoCodecs } from '../../src/lib/rtc/sdp';
import { classifyAddress, describePath, sameSegment } from '../../src/lib/rtc/stats';
import type { CameraTelemetry, PathInfo } from '../../src/lib/rtc/protocol';
import type { ReceiverSample } from '../../src/lib/rtc/stats';

/** Shape of what Safari 18+ offers, in Safari's own order (from WebKit's RTCDefaultVideoEncoderFactory). */
const SAFARI_CODECS = [
  { mimeType: 'video/H264', sdpFmtpLine: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640c1f' },
  { mimeType: 'video/H264', sdpFmtpLine: 'level-asymmetry-allowed=1;packetization-mode=0;profile-level-id=640c1f' },
  { mimeType: 'video/H264', sdpFmtpLine: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f' },
  { mimeType: 'video/H264', sdpFmtpLine: 'level-asymmetry-allowed=1;packetization-mode=0;profile-level-id=42e01f' },
  { mimeType: 'video/H265' },
  { mimeType: 'video/VP8' },
  { mimeType: 'video/VP9', sdpFmtpLine: 'profile-id=0' },
  { mimeType: 'video/VP9', sdpFmtpLine: 'profile-id=2' },
  { mimeType: 'video/rtx' },
  { mimeType: 'video/red' },
  { mimeType: 'video/ulpfec' },
];

describe('codec selection', () => {
  it('recognises codec families', () => {
    expect(codecFamily('video/H264')).toBe('H264');
    expect(codecFamily('video/h265')).toBe('H265');
    expect(codecFamily('video/AV1')).toBe('AV1');
    expect(codecFamily('video/rtx')).toBeNull();
    expect(codecFamily(null)).toBeNull();
  });

  it('prefers H.264 up to 1080p and HEVC above it', () => {
    expect(autoCodecOrder(1920)[0]).toBe('H264');
    expect(autoCodecOrder(3840)[0]).toBe('H265');
    expect(cameraCodecPreference('auto', 3840, ['H264', 'VP8'])).toEqual(['H264', 'VP8']);
    expect(cameraCodecPreference('VP9', 1920, ['H264', 'VP9', 'VP8'])[0]).toBe('VP9');
  });

  it('puts the camera’s first choice first, High profile before Baseline, and keeps RTX/FEC', () => {
    const ordered = orderReceiveCodecs(SAFARI_CODECS, ['H264', 'H265', 'VP9', 'VP8']);
    expect(ordered[0]).toEqual(SAFARI_CODECS[0]); // H.264 High, packetization-mode 1
    expect(ordered[1]!.sdpFmtpLine).toContain('42e01f'); // baseline mode 1 beats high mode 0
    expect(ordered.map((c) => c.mimeType).slice(-3)).toEqual(['video/rtx', 'video/red', 'video/ulpfec']);

    const hevcFirst = orderReceiveCodecs(SAFARI_CODECS, ['H265', 'H264']);
    expect(hevcFirst[0]!.mimeType).toBe('video/H265');
    // Families the camera cannot encode are not offered at all.
    expect(hevcFirst.some((c) => c.mimeType === 'video/VP8')).toBe(false);
  });

  it('falls back to the untouched list when nothing matches', () => {
    expect(orderReceiveCodecs(SAFARI_CODECS, ['AV1'])).toEqual(SAFARI_CODECS);
  });

  it('names codecs for the HUD', () => {
    expect(describeCodec('video/H264', 'profile-level-id=640c1f')).toBe('H.264 High');
    expect(describeCodec('video/H264', 'profile-level-id=42e01f')).toBe('H.264 Baseline');
    expect(describeCodec('video/H265')).toBe('HEVC');
    expect(describeCodec(null)).toBe('—');
  });
});

const SDP = [
  'v=0',
  'o=- 1 2 IN IP4 127.0.0.1',
  's=-',
  't=0 0',
  'a=group:BUNDLE 0 1',
  'm=video 9 UDP/TLS/RTP/SAVPF 96 97 98 99 100',
  'c=IN IP4 0.0.0.0',
  'a=mid:0',
  'a=recvonly',
  'a=rtpmap:96 H264/90000',
  'a=fmtp:96 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640c1f',
  'a=rtpmap:97 rtx/90000',
  'a=fmtp:97 apt=96',
  'a=rtpmap:98 VP8/90000',
  'a=rtpmap:99 H265/90000',
  'a=rtpmap:100 red/90000',
  'a=candidate:1 1 udp 2122260223 192.168.1.20 54321 typ host generation 0',
  'a=candidate:2 1 udp 1686052607 203.0.113.5 54321 typ srflx raddr 192.168.1.20 rport 54321',
  'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
  'a=mid:1',
  'a=sctp-port:5000',
  '',
].join('\r\n');

describe('sdp helpers', () => {
  it('adds bitrate hints to every media codec and nothing else', () => {
    const out = addVideoBitrateHints(SDP, { startKbps: 9000, maxKbps: 24000 });
    expect(out).toContain('a=fmtp:96 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640c1f;x-google-start-bitrate=9000;x-google-max-bitrate=24000');
    expect(out).toContain('a=rtpmap:98 VP8/90000\r\na=fmtp:98 x-google-start-bitrate=9000;x-google-max-bitrate=24000');
    expect(out).toContain('a=rtpmap:99 H265/90000\r\na=fmtp:99 x-google-start-bitrate=9000;x-google-max-bitrate=24000');
    // RTX keeps its own fmtp, RED gets none, and the data channel section is untouched.
    expect(out).toContain('a=fmtp:97 apt=96\r\n');
    expect(out).not.toContain('a=fmtp:100');
    expect(out.split('m=application')[1]).toBe(SDP.split('m=application')[1]);
    expect(out.endsWith('\r\n')).toBe(true);
  });

  it('is idempotent and replaces earlier hints', () => {
    const once = addVideoBitrateHints(SDP, { startKbps: 9000, maxKbps: 24000 });
    const twice = addVideoBitrateHints(once, { startKbps: 5000, maxKbps: 16000 });
    expect(twice).not.toContain('x-google-start-bitrate=9000');
    expect((twice.match(/x-google-start-bitrate=5000/g) ?? []).length).toBe(3);
    expect(addVideoBitrateHints(SDP, {})).toBe(SDP);
  });

  it('lists video codecs in m-line order without RTX/RED', () => {
    expect(listVideoCodecs(SDP).map((c) => c.name)).toEqual(['H264', 'VP8', 'H265']);
    expect(countCandidates(SDP)).toEqual({ host: 1, srflx: 1 });
  });
});

describe('network path', () => {
  it('classifies addresses by range', () => {
    expect(classifyAddress('192.168.1.20')).toBe('private');
    expect(classifyAddress('10.0.0.4')).toBe('private');
    expect(classifyAddress('172.20.10.2')).toBe('hotspot');
    expect(classifyAddress('172.20.11.2')).toBe('private');
    expect(classifyAddress('169.254.12.9')).toBe('linklocal');
    expect(classifyAddress('100.72.3.1')).toBe('cgnat');
    expect(classifyAddress('203.0.113.5')).toBe('public');
    expect(classifyAddress('fe80::1c2a:ff:fe00:1')).toBe('linklocal');
    expect(classifyAddress('fd12:3456::1')).toBe('private');
    expect(classifyAddress('2001:db8::1')).toBe('public');
    expect(classifyAddress('3f2c9c1e-aaaa-bbbb-cccc-0123456789ab.local')).toBe('mdns');
    expect(classifyAddress(null)).toBe('unknown');
  });

  it('compares network segments', () => {
    expect(sameSegment('203.0.113.5', '203.0.113.77')).toBe(true);
    expect(sameSegment('203.0.113.5', '198.51.100.7')).toBe(false);
    expect(sameSegment('2001:db8:1:2::10', '2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe(true);
    expect(sameSegment('2001:db8:1:2::10', '2001:db8:1:3::10')).toBe(false);
    expect(sameSegment('192.168.1.2', '2001:db8::1')).toBe(false);
    expect(sameSegment(null, '10.0.0.1')).toBe(false);
  });

  it('describes the path from candidate types first, addresses second', () => {
    expect(describePath('relay', 'host', null, null)).toBe('relay');
    expect(describePath('srflx', 'host', '203.0.113.5', '192.168.1.3')).toBe('internet');
    expect(describePath('host', 'host', '192.168.1.2', '192.168.1.3')).toBe('lan');
    expect(describePath('host', 'prflx', '172.20.10.1', '172.20.10.2')).toBe('hotspot');
    expect(describePath('host', 'host', '169.254.3.3', '169.254.9.9')).toBe('linklocal');
    // Two peers on one public segment (a lab network, or one machine) are local to each other.
    expect(describePath('host', 'host', '21.0.0.14', '21.0.0.14')).toBe('lan');
    expect(describePath('host', 'host', '2001:db8:1:2::10', '2001:db8:9:9::10')).toBe('internet');
    // Safari hides host/prflx addresses: direct, but nothing more can be claimed.
    expect(describePath('host', 'prflx', null, null)).toBe('unknown');
    expect(describePath('host', 'prflx', '192.168.1.2', null)).toBe('lan');
    expect(describePath('host', 'prflx', '100.72.3.1', null)).toBe('unknown');
    // iPhone as hotspot host offers its cellular address; the iPad's hotspot address still identifies the link.
    expect(describePath('host', 'prflx', '100.72.3.1', '172.20.10.2')).toBe('hotspot');
    expect(describePath(null, null, null, null)).toBe('unknown');
  });

  it('recovers hidden addresses from the exchanged candidates', () => {
    expect(parseCandidate('candidate:1 1 udp 2122260223 192.168.1.20 54321 typ host generation 0')).toEqual({
      protocol: 'udp',
      address: '192.168.1.20',
      port: 54321,
      type: 'host',
    });
    expect(parseCandidate('garbage')).toBeNull();

    const book = new CandidateBook();
    book.addLocal('candidate:1 1 udp 2122260223 172.20.10.1 50000 typ host');
    book.addLocal('candidate:9 1 udp 2122260223 0a1b2c3d-1111-2222-3333-444455556666.local 50001 typ host');
    book.addRemote('candidate:2 1 udp 2122260223 172.20.10.2 61000 typ host');
    expect(book.localHostAddresses()).toEqual(['172.20.10.1']);

    const hidden: PathInfo = {
      kind: 'unknown',
      localType: 'host',
      remoteType: 'host',
      protocol: 'udp',
      relayProtocol: null,
      localAddress: null,
      remoteAddress: null,
      localPort: 50000,
      remotePort: 61000,
    };
    const refined = book.refine(hidden)!;
    expect(refined.localAddress).toBe('172.20.10.1');
    expect(refined.remoteAddress).toBe('172.20.10.2');
    expect(refined.kind).toBe('hotspot');
    // An mDNS-only match reveals nothing and must not be presented as an address.
    expect(book.refine({ ...hidden, localPort: 50001, remotePort: 1 })!.localAddress).toBeNull();
  });
});

describe('bitrate targets', () => {
  it('scales with pixels, frame rate and codec efficiency', () => {
    const p1080p30 = targetBitrate(1920, 1080, 30, 'H264', 'max');
    const p1080p60 = targetBitrate(1920, 1080, 60, 'H264', 'max');
    const uhd30 = targetBitrate(3840, 2160, 30, 'H264', 'max');
    const uhd30hevc = targetBitrate(3840, 2160, 30, 'H265', 'max');
    expect(p1080p30).toBeGreaterThan(14e6);
    expect(p1080p30).toBeLessThan(18e6);
    expect(p1080p60).toBeGreaterThan(p1080p30 * 1.3);
    expect(p1080p60).toBeLessThan(p1080p30 * 2);
    expect(uhd30).toBeGreaterThan(40e6);
    expect(uhd30hevc).toBeLessThan(uhd30 * 0.7);
    // Portrait frames (iOS rotates them) get the same budget.
    expect(targetBitrate(1080, 1920, 30, 'H264', 'max')).toBe(p1080p30);
  });

  it('honours the quality mode and explicit Mbit/s values, within sane bounds', () => {
    const max = targetBitrate(1920, 1080, 30, 'H264', 'max');
    expect(targetBitrate(1920, 1080, 30, 'H264', 'high')).toBeCloseTo(max * 0.6, -4);
    expect(targetBitrate(1920, 1080, 30, 'H264', 'balanced')).toBeCloseTo(max * 0.35, -4);
    expect(targetBitrate(1920, 1080, 30, 'H264', '12')).toBe(12_000_000);
    expect(targetBitrate(320, 240, 15, 'H264', 'max')).toBe(1_500_000);
    expect(targetBitrate(7680, 4320, 60, 'VP8', 'max')).toBe(80_000_000);
    expect(startBitrate(24e6)).toBe(12_000_000);
    expect(startBitrate(4e6)).toBe(2_400_000);
  });
});

const baseReceiver: ReceiverSample = {
  at: 0, bitrate: 20e6, width: 1920, height: 1080, fps: 30, framesDecoded: 100, framesDropped: 0, framesReceived: 100,
  keyFramesDecoded: 1, packetsLost: 0, lossPct: 0, jitterMs: 2, jitterBufferMs: 18, decodeMs: 4, processingMs: 22,
  freezeCount: 0, totalFreezeSeconds: 0, nackCount: 0, pliCount: 0, codecMime: 'video/H264', codecFmtp: null,
  decoder: null, hardware: null, rttMs: 4, path: null, estimatedPlayoutTimestamp: null,
};

const baseCamera: CameraTelemetry = {
  capture: { w: 1920, h: 1080, fps: 30 }, requested: { w: 1920, h: 1080, fps: 30 }, sent: { w: 1920, h: 1080, fps: 30 },
  bitrate: 15e6, targetBitrate: 16e6, maxBitrate: 16e6, codec: 'video/H264', codecDetail: 'H.264 High', encoder: null,
  hardware: null, encodeMs: 6, limitation: 'none', rttMs: 4, lossPct: 0, availableBitrate: 30e6, path: null, battery: null,
  visible: true, interrupted: false, facing: 'environment', lens: 'Back Camera', torch: false, zoom: 1, modeNotice: null,
};

describe('link quality and latency', () => {
  it('scores a clean LAN link as excellent and names the worst problem otherwise', () => {
    const clean = scoreLink({ connected: true, lossPct: 0, rttMs: 4, jitterMs: 2, fps: 30, expectedFps: 30, recentFreeze: false, bitrate: 15e6, targetBitrate: 16e6, limitation: 'none', relayed: false });
    expect(clean).toMatchObject({ bars: 4, label: 'Excellent', worst: null });

    const lossy = scoreLink({ connected: true, lossPct: 4, rttMs: 30, jitterMs: 15, fps: 30, expectedFps: 30, recentFreeze: false, bitrate: 15e6, targetBitrate: 16e6, limitation: 'none', relayed: false });
    expect(lossy.bars).toBeLessThan(4);
    expect(lossy.worst).toMatch(/Packet loss/);

    expect(scoreLink({ connected: false, lossPct: null, rttMs: null, jitterMs: null, fps: null, expectedFps: null, recentFreeze: false, bitrate: null, targetBitrate: null, limitation: null, relayed: false }).bars).toBe(0);
  });

  it('sums the measured stages when no per-frame timestamp exists, and says which method was used', () => {
    const estimated = estimateLatency(baseReceiver, baseCamera, null)!;
    expect(estimated.method).toBe('estimated');
    expect(estimated.totalMs).toBeCloseTo(6 + 2 + 18 + 4, 5);

    const measured = estimateLatency(baseReceiver, baseCamera, 48)!;
    expect(measured.method).toBe('measured');
    expect(measured.totalMs).toBe(48);

    // Without the network and buffer figures there is nothing honest to report.
    expect(estimateLatency({ ...baseReceiver, rttMs: null, jitterBufferMs: null }, { ...baseCamera, rttMs: null }, null)).toBeNull();
  });

  it('computes a rolling median', () => {
    const median = new RollingMedian(5);
    expect(median.median()).toBeNull();
    for (const v of [50, 10, 40, 20, 30]) median.push(v);
    expect(median.median()).toBe(30);
    median.push(1000);
    expect(median.median()).toBe(30); // one outlier does not move it
  });
});

describe('alerts never stay silent about reduced quality', () => {
  it('is quiet when everything matches', () => {
    expect(buildAlerts(baseCamera, baseReceiver)).toEqual([]);
  });

  it('explains an encoder downscale with the real numbers and the cause', () => {
    const alerts = buildAlerts({ ...baseCamera, sent: { w: 1280, h: 720, fps: 30 }, limitation: 'bandwidth' }, baseReceiver);
    expect(alerts[0]!.text).toBe('Sending 1280×720 instead of the captured 1920×1080: the network cannot carry more.');
  });

  it('treats a rotated frame as the same size', () => {
    expect(buildAlerts({ ...baseCamera, capture: { w: 1080, h: 1920, fps: 30 } }, baseReceiver)).toEqual([]);
  });

  it('explains a frame-rate drop, a camera that could not deliver the mode, and a backgrounded app', () => {
    expect(buildAlerts({ ...baseCamera, sent: { w: 1920, h: 1080, fps: 14 }, limitation: 'cpu' }, baseReceiver)[0]!.text).toMatch(
      /Sending 14 fps of the 30 fps captured: the phone’s encoder cannot keep up/,
    );
    const notice = '60 fps is not available at 1920×1080 on this camera. Capturing 1920×1080 at 30 fps.';
    expect(buildAlerts({ ...baseCamera, modeNotice: notice }, baseReceiver)[0]!.text).toBe(notice);
    const background = buildAlerts({ ...baseCamera, visible: false }, baseReceiver)[0]!;
    expect(background.level).toBe('bad');
    expect(background.text).toMatch(/background/);
  });

  it('flags loss and relayed paths', () => {
    const alerts = buildAlerts(baseCamera, { ...baseReceiver, lossPct: 7, path: { kind: 'relay', localType: 'relay', remoteType: 'host', protocol: 'udp', relayProtocol: 'udp', localAddress: null, remoteAddress: null } });
    expect(alerts.map((a) => a.id)).toEqual(['loss', 'relay']);
    expect(alerts[0]!.level).toBe('bad');
  });
});
