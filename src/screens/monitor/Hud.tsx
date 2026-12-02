import { useNow } from '../../app/hooks';
import { describeCodec } from '../../lib/rtc/codecs';
import type { MonitorState } from '../../lib/rtc/monitorSession';
import { pathShortLabel } from '../../lib/rtc/stats';
import { formatBitrate, formatBytes, formatDuration, resolutionName } from '../../lib/util/misc';
import { Divider, Readout, SignalBars, StatusDot, cx } from '../../ui/primitives';

export interface RecordingInfo {
  recording: boolean;
  startedAt: number;
  bytes: number;
}

interface HudProps {
  state: MonitorState;
  videoSize: { width: number; height: number } | null;
  recording: RecordingInfo;
  visible: boolean;
}

/**
 * Status strip across the top of the picture. Every figure is a measurement
 * from this device's decoder or from the camera's own report; nothing shown
 * here is a requested or nominal value.
 */
export function Hud({ state, videoSize, recording, visible }: HudProps) {
  const now = useNow(1000, recording.recording);
  const { stats, cameraTelemetry: cam, latency, quality, phase } = state;

  const live = phase === 'live';
  const width = stats?.width ?? videoSize?.width ?? null;
  const height = stats?.height ?? videoSize?.height ?? null;
  const fps = stats?.fps;
  const statusLabel = live ? (state.hasVideo ? 'LIVE' : 'LINK UP') : phase === 'connecting' ? 'CONNECTING' : 'RECONNECTING';
  const statusTone = live ? (state.hasVideo ? 'ok' : 'warn') : 'warn';
  const codec = stats?.codecMime ? describeCodec(stats.codecMime, stats.codecFmtp) : (cam?.codecDetail ?? '—');
  const battery = cam?.battery ?? null;

  return (
    <div
      className={cx(
        'pointer-events-none absolute inset-x-0 top-0 z-20 transition-opacity duration-200',
        visible ? 'opacity-100' : 'opacity-0',
      )}
      data-testid="hud"
      aria-hidden={!visible}
    >
      <div className="pt-safe px-safe bg-gradient-to-b from-black/75 to-transparent pb-5">
        <div className="mx-2 mt-2 flex h-10 items-stretch overflow-x-auto rounded-[8px] border border-line bg-ink-1/80 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <div className="flex shrink-0 items-center gap-2 px-3" data-testid="hud-status">
            <StatusDot tone={statusTone} blink={!live} />
            <span className={cx('label !text-[9px]', live && state.hasVideo ? '!text-ok' : '!text-warn')}>{statusLabel}</span>
          </div>
          <Divider vertical />
          <Readout
            label="Res"
            testId="hud-res"
            value={width && height ? `${width}×${height}` : '—'}
            unit={width && height ? resolutionName(width, height) : undefined}
            className="self-center"
          />
          <Divider vertical />
          <Readout label="Fps" testId="hud-fps" value={fps != null ? fps.toFixed(fps < 10 ? 1 : 0) : '—'} className="self-center" />
          <Divider vertical />
          <Readout label="Rate" testId="hud-rate" value={formatBitrate(stats?.bitrate)} className="self-center" />
          <Divider vertical />
          <Readout
            label={latency?.method === 'measured' ? 'Latency' : 'Latency est'}
            testId="hud-latency"
            value={latency ? `${latency.method === 'estimated' ? '~' : ''}${Math.round(latency.totalMs)}` : '—'}
            unit={latency ? 'ms' : undefined}
            tone={latency ? (latency.totalMs > 300 ? 'bad' : latency.totalMs > 150 ? 'warn' : undefined) : undefined}
            className="self-center"
          />
          <Divider vertical />
          <Readout label="Codec" testId="hud-codec" value={codec} className="self-center" />
          <Divider vertical />
          <div className="flex shrink-0 flex-col justify-center px-2.5 leading-none" data-testid="hud-link" title={quality.worst ?? quality.label}>
            <span className="label !text-[8px]">Link</span>
            <span className="mt-[3px] flex items-center gap-1.5">
              <SignalBars bars={live ? quality.bars : 0} />
              <span className={cx('readout text-[11px]', stats?.path?.kind === 'relay' ? 'text-warn' : 'text-fg')}>
                {pathShortLabel(stats?.path ?? null)}
              </span>
            </span>
          </div>
          {battery && (
            <>
              <Divider vertical />
              <Readout
                label="Cam batt"
                value={`${Math.round(battery.level * 100)}%`}
                unit={battery.charging ? 'chg' : undefined}
                tone={battery.level <= 0.15 && !battery.charging ? 'bad' : undefined}
                className="self-center"
              />
            </>
          )}
          {recording.recording && (
            <>
              <Divider vertical />
              <div className="flex shrink-0 items-center gap-2 px-3" data-testid="hud-rec">
                <StatusDot tone="rec" blink />
                <span className="readout text-[12px] text-rec">
                  REC {formatDuration((now - recording.startedAt) / 1000)}
                </span>
                <span className="readout text-[10px] text-fg-3">{formatBytes(recording.bytes)}</span>
              </div>
            </>
          )}
          <span className="min-w-2 flex-1" />
          {state.camera && (
            <div className="hidden shrink-0 items-center px-3 md:flex">
              <span className="label truncate">{state.camera.label}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
