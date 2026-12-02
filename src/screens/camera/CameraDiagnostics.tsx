import { useNow } from '../../app/hooks';
import type { CameraState } from '../../lib/camera/controller';
import type { CameraLinkState } from '../../lib/rtc/cameraSession';
import { describeCodec } from '../../lib/rtc/codecs';
import { formatBitrate, formatDuration } from '../../lib/util/misc';
import { Notice, SectionTitle, Sheet } from '../../ui/primitives';
import { EnvironmentRows, LogPanel, PathRows, RelayList, Row, ms, pct } from '../shared/DiagParts';

const LIMITATION_TEXT: Record<string, string> = {
  none: 'nothing — sending at full quality',
  cpu: 'this device’s encoder (CPU / heat)',
  bandwidth: 'the network',
  other: 'other',
};

export function CameraDiagnostics({
  cam,
  link,
  wakeLock,
  onClose,
}: {
  cam: CameraState;
  link: CameraLinkState;
  wakeLock: { supported: boolean; held: boolean };
  onClose: () => void;
}) {
  const { stats, monitorTelemetry: mon } = link;
  const now = useNow(1000);
  const expiresIn = link.sessionExpiresAt ? Math.max(0, (link.sessionExpiresAt - now) / 1000) : null;
  return (
    <Sheet title="Diagnostics" onClose={onClose} wide testId="camera-diagnostics">
      <SectionTitle>Link</SectionTitle>
      <Row label="State" value={`${link.phase} · ICE ${link.iceState}`} tone={link.phase === 'live' ? 'ok' : 'warn'} />
      <Row label="Monitor" value={link.monitor?.label ?? '—'} />
      <PathRows path={stats?.path ?? null} localAddresses={link.localAddresses} />
      <Row label="Round trip" value={ms(stats?.rttMs, 1)} />
      <Row label="Loss reported" value={pct(stats?.lossPct)} tone={(stats?.lossPct ?? 0) >= 2 ? 'warn' : undefined} />
      <Row label="Bandwidth estimate" value={formatBitrate(stats?.availableBitrate)} />
      <Row label="Control channel" value={link.channelOpen ? (link.monitorAlive ? 'open' : 'open, monitor silent') : 'closed'} />
      <Row label="Session expires" value={expiresIn != null ? `in ${formatDuration(expiresIn)}` : '—'} />
      <p className="mt-2 text-[11px] leading-relaxed text-fg-3">
        To confirm a wired link, compare “This device” with the address under Settings → Ethernet. Browsers do not
        tell web apps which kind of interface an address belongs to.
      </p>

      <SectionTitle>Capture and encode</SectionTitle>
      <Row label="Camera" value={cam.deviceLabel ?? '—'} />
      <Row label="Requested" value={`${cam.requested.width}×${cam.requested.height} @ ${cam.requested.fps}`} />
      <Row
        label="Capturing"
        value={cam.actual ? `${cam.actual.width}×${cam.actual.height}${cam.actual.fps != null ? ` @ ${Math.round(cam.actual.fps)}` : ''}` : '—'}
      />
      <Row label="Sending" value={stats?.width && stats.height ? `${stats.width}×${stats.height}${stats.fps != null ? ` @ ${stats.fps.toFixed(1)}` : ''}` : '—'} />
      <Row label="Bitrate" value={`${formatBitrate(stats?.bitrate)} of ${formatBitrate(link.maxBitrate)} ceiling`} />
      <Row label="Codec" value={stats?.codecMime ? describeCodec(stats.codecMime, stats.codecFmtp) : '—'} />
      <Row
        label="Encoder"
        value={
          stats?.encoder
            ? `${stats.encoder}${stats.hardware === true ? ' · hardware' : stats.hardware === false ? ' · software' : ''}`
            : 'not reported by this browser'
        }
      />
      <Row label="Encode time" value={ms(stats?.encodeMs, 1)} />
      <Row
        label="Limited by"
        value={stats?.limitation ? (LIMITATION_TEXT[stats.limitation] ?? stats.limitation) : 'not reported'}
        tone={stats?.limitation && stats.limitation !== 'none' ? 'warn' : undefined}
      />
      <Row label="Keyframe requests" value={stats?.pliCount ?? '—'} />
      {cam.modeNotice && (
        <div className="mt-2">
          <Notice tone="warn">{cam.modeNotice}</Notice>
        </div>
      )}

      <SectionTitle>Monitor report</SectionTitle>
      {mon ? (
        <>
          <Row label="Receiving" value={mon.received ? `${mon.received.w}×${mon.received.h}${mon.received.fps != null ? ` @ ${mon.received.fps.toFixed(1)}` : ''}` : '—'} />
          <Row label="Bitrate" value={formatBitrate(mon.bitrate)} />
          <Row label="Packet loss" value={pct(mon.lossPct)} />
          <Row label="Jitter" value={ms(mon.jitterMs, 1)} />
          <Row label="Latency" value={ms(mon.latencyMs)} />
          <Row label="Link quality" value={`${mon.quality}/100`} />
          <Row label="Recording" value={mon.recording ? 'recording on the monitor' : 'no'} tone={mon.recording ? 'bad' : undefined} />
        </>
      ) : (
        <p className="text-[12px] text-fg-3">No report from the monitor yet.</p>
      )}

      <SectionTitle>Signaling relays</SectionTitle>
      <RelayList relays={link.relays} />

      <SectionTitle>This device</SectionTitle>
      <EnvironmentRows wakeLock={wakeLock} />
      <p className="mt-2 text-[11px] leading-relaxed text-fg-3">
        iOS stops the camera whenever CAMLINK is not the app in front or the phone is locked. Keep this screen open
        while shooting; the stream resumes by itself when you return.
      </p>

      <SectionTitle>Event log</SectionTitle>
      <LogPanel />
    </Sheet>
  );
}
