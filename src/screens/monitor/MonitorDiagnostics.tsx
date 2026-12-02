import { useNow } from '../../app/hooks';
import { describeCodec } from '../../lib/rtc/codecs';
import type { MonitorState } from '../../lib/rtc/monitorSession';
import { formatBitrate, formatDuration } from '../../lib/util/misc';
import { SectionTitle, Sheet } from '../../ui/primitives';
import { EnvironmentRows, LogPanel, PathRows, RelayList, Row, ms, pct } from '../shared/DiagParts';

const LIMITATION_TEXT: Record<string, string> = {
  none: 'none',
  cpu: 'encoder (CPU / thermal)',
  bandwidth: 'network bandwidth',
  other: 'other',
};

export function MonitorDiagnostics({
  state,
  wakeLock,
  onClose,
}: {
  state: MonitorState;
  wakeLock: { supported: boolean; held: boolean };
  onClose: () => void;
}) {
  const { stats, cameraTelemetry: cam, latency, quality } = state;
  const now = useNow(1000);
  const expiresIn = state.sessionExpiresAt ? Math.max(0, (state.sessionExpiresAt - now) / 1000) : null;
  return (
    <Sheet title="Diagnostics" onClose={onClose} wide testId="diagnostics-sheet">
      <SectionTitle>Link</SectionTitle>
      <Row label="State" value={`${state.phase} · ICE ${state.iceState}`} tone={state.phase === 'live' ? 'ok' : 'warn'} />
      <Row label="Quality" value={`${quality.label} (${quality.score}/100)${quality.worst ? ` · ${quality.worst}` : ''}`} />
      <PathRows path={stats?.path ?? null} />
      <Row label="Round trip" value={ms(stats?.rttMs ?? cam?.rttMs, 1)} />
      <Row label="Packet loss" value={pct(stats?.lossPct)} tone={(stats?.lossPct ?? 0) >= 2 ? 'warn' : undefined} />
      <Row label="Jitter" value={ms(stats?.jitterMs, 1)} />
      <Row label="Control channel" value={state.channelOpen ? (state.cameraAlive ? 'open' : 'open, camera silent') : 'closed'} />
      <Row label="Session expires" value={expiresIn != null ? `in ${formatDuration(expiresIn)}` : '—'} />

      <SectionTitle>Latency</SectionTitle>
      <Row
        label="Capture to display"
        value={latency ? `${latency.method === 'estimated' ? '~' : ''}${Math.round(latency.totalMs)} ms` : '—'}
      />
      <Row
        label="Method"
        value={
          latency
            ? latency.method === 'measured'
              ? 'per-frame capture timestamps'
              : 'sum of measured stages'
            : 'not enough data yet'
        }
      />
      <Row label="Encode" value={ms(latency?.encodeMs, 1)} />
      <Row label="Network (one way)" value={ms(latency?.networkMs, 1)} />
      <Row label="Jitter buffer" value={ms(latency?.bufferMs, 1)} />
      <Row label="Decode" value={ms(latency?.decodeMs, 1)} />
      <p className="mt-2 text-[11px] leading-relaxed text-fg-3">
        The camera sensor’s readout and this display’s refresh add roughly one frame each and are not included: a web
        page cannot measure them.
      </p>

      <SectionTitle>Received video</SectionTitle>
      <Row label="Frame" value={stats?.width && stats.height ? `${stats.width}×${stats.height}` : '—'} />
      <Row label="Frame rate" value={stats?.fps != null ? `${stats.fps.toFixed(1)} fps` : '—'} />
      <Row label="Bitrate" value={formatBitrate(stats?.bitrate)} />
      <Row label="Codec" value={stats?.codecMime ? describeCodec(stats.codecMime, stats.codecFmtp) : '—'} />
      <Row
        label="Decoder"
        value={
          stats?.decoder
            ? `${stats.decoder}${stats.hardware === true ? ' · hardware' : stats.hardware === false ? ' · software' : ''}`
            : 'not reported by this browser'
        }
      />
      <Row label="Frames dropped" value={stats?.framesDropped ?? '—'} />
      <Row label="Freezes" value={stats?.freezeCount ?? '—'} />
      <Row label="Keyframe requests" value={stats?.pliCount ?? '—'} />

      <SectionTitle>Camera report</SectionTitle>
      {cam ? (
        <>
          <Row label="Requested" value={cam.requested ? `${cam.requested.w}×${cam.requested.h} @ ${cam.requested.fps}` : '—'} />
          <Row label="Capturing" value={cam.capture ? `${cam.capture.w}×${cam.capture.h}${cam.capture.fps != null ? ` @ ${cam.capture.fps.toFixed(1)}` : ''}` : '—'} />
          <Row label="Sending" value={cam.sent ? `${cam.sent.w}×${cam.sent.h}${cam.sent.fps != null ? ` @ ${cam.sent.fps.toFixed(1)}` : ''}` : '—'} />
          <Row label="Bitrate" value={`${formatBitrate(cam.bitrate)} of ${formatBitrate(cam.maxBitrate)} ceiling`} />
          <Row label="Bandwidth estimate" value={formatBitrate(cam.availableBitrate)} />
          <Row
            label="Limited by"
            value={cam.limitation ? (LIMITATION_TEXT[cam.limitation] ?? cam.limitation) : 'not reported'}
            tone={cam.limitation && cam.limitation !== 'none' ? 'warn' : undefined}
          />
          <Row
            label="Encoder"
            value={
              cam.encoder
                ? `${cam.encoder}${cam.hardware === true ? ' · hardware' : cam.hardware === false ? ' · software' : ''}`
                : 'not reported by this browser'
            }
          />
          <Row label="Lens" value={cam.lens ?? '—'} />
          <Row label="App" value={cam.visible ? (cam.interrupted ? 'interrupted by iOS' : 'in front') : 'in background'} tone={cam.visible && !cam.interrupted ? undefined : 'bad'} />
          <Row label="Battery" value={cam.battery ? `${Math.round(cam.battery.level * 100)}%${cam.battery.charging ? ' charging' : ''}` : 'not exposed by the camera’s browser'} />
        </>
      ) : (
        <p className="text-[12px] text-fg-3">No report from the camera yet.</p>
      )}

      <SectionTitle>Signaling relays</SectionTitle>
      <RelayList relays={state.relays} />
      <Row
        label="TURN"
        value={state.ice?.hasTurn ? `configured (${state.ice.turnSource})${state.ice.relayOnly ? ' · relay only' : ''}` : 'not configured · direct links only'}
      />

      <SectionTitle>This device</SectionTitle>
      <EnvironmentRows wakeLock={wakeLock} />

      <SectionTitle>Event log</SectionTitle>
      <LogPanel />
    </Sheet>
  );
}
