import { useCallback, useEffect, useRef, useState } from 'react';
import { useAutoHide, useWakeLock } from '../../app/hooks';
import type { CameraController, CameraState } from '../../lib/camera/controller';
import { localCameraCaps, modePriority, runLocalCameraCommand } from '../../lib/camera/localCommands';
import { savePreferredMode } from '../../lib/camera/preferences';
import { lockOrientation, unlockOrientation } from '../../lib/platform/orientation';
import type { CameraLinkState, CameraSession } from '../../lib/rtc/cameraSession';
import { describeCodec, sendCodecFamilies } from '../../lib/rtc/codecs';
import type { CameraCapsMessage, CameraCommand } from '../../lib/rtc/protocol';
import type { BitrateMode } from '../../lib/rtc/quality';
import { pathShortLabel } from '../../lib/rtc/stats';
import { formatBitrate, resolutionName } from '../../lib/util/misc';
import { Icon } from '../../ui/icons';
import { Button, Divider, IconButton, Readout, Sheet, SignalBars, Slider, Spinner, StatusDot, cx } from '../../ui/primitives';
import { CameraControls } from '../shared/CameraControls';
import { CameraDiagnostics } from './CameraDiagnostics';

interface Props {
  camera: CameraController;
  session: CameraSession;
  cam: CameraState;
  link: CameraLinkState;
  onGuide: () => void;
  onExit: () => void;
}

type SheetName = 'controls' | 'info' | 'lock';

function barsFor(score: number | undefined, live: boolean): 0 | 1 | 2 | 3 | 4 {
  if (!live || score == null) return 0;
  return score >= 85 ? 4 : score >= 65 ? 3 : score >= 40 ? 2 : 1;
}

/** Explains, with the real numbers, anything that keeps the stream below what was asked for. */
function cameraAlert(cam: CameraState, link: CameraLinkState): { tone: 'warn' | 'bad' | 'info'; text: string } | null {
  if (cam.interrupted) return { tone: 'bad', text: 'iOS has paused the camera (call, Siri or another app). It resumes when the interruption ends.' };
  if (link.problem) return { tone: 'warn', text: `${link.problem.title}. ${link.problem.detail}` };
  if (link.notice) return { tone: 'info', text: link.notice };
  if (cam.modeNotice) return { tone: 'warn', text: cam.modeNotice };
  const stats = link.stats;
  if (stats && cam.actual) {
    const sentPixels = (stats.width ?? 0) * (stats.height ?? 0);
    const capturedPixels = cam.actual.width * cam.actual.height;
    const cause = stats.limitation === 'cpu' ? 'this phone’s encoder cannot keep up' : stats.limitation === 'bandwidth' ? 'the network cannot carry more' : 'the encoder reduced it';
    if (sentPixels > 0 && sentPixels < capturedPixels * 0.95) {
      return { tone: 'warn', text: `Sending ${stats.width}×${stats.height} instead of ${cam.actual.width}×${cam.actual.height}: ${cause}.` };
    }
    if (cam.actual.fps && stats.fps != null && stats.fps > 0 && stats.fps < cam.actual.fps * 0.8) {
      return { tone: 'warn', text: `Sending ${Math.round(stats.fps)} of ${Math.round(cam.actual.fps)} fps: ${cause}.` };
    }
    if (stats.limitation === 'bandwidth' && stats.bitrate != null && link.maxBitrate && stats.bitrate < link.maxBitrate * 0.5) {
      return {
        tone: 'warn',
        text: `The network is holding the stream to ${formatBitrate(stats.bitrate)} of a ${formatBitrate(link.maxBitrate)} ceiling.`,
      };
    }
  }
  return null;
}

/**
 * The camera while it is transmitting. The screen stays quiet on purpose:
 * read-outs refresh once a second, the controls fade away, and Standby blanks
 * the screen completely to save power and heat while the stream continues.
 */
export function StreamView({ camera, session, cam, link, onGuide, onExit }: Props) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [sheet, setSheet] = useState<SheetName | null>(null);
  const [standby, setStandby] = useState(false);
  const [clean, setClean] = useState(false);
  const [cleanHint, setCleanHint] = useState(false);
  const [zoomOpen, setZoomOpen] = useState(false);
  const [locked, setLocked] = useState(false);
  const [lockMessage, setLockMessage] = useState<string | null>(null);
  const wakeLock = useWakeLock(true);
  const chrome = useAutoHide(4000, sheet !== null || zoomOpen);

  // Detach the preview in standby so nothing is decoded or composited for a blank screen.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.srcObject = standby ? null : cam.stream;
    if (!standby && cam.stream) void video.play().catch(() => undefined);
  }, [cam.stream, standby]);

  useEffect(() => {
    if (!cleanHint) return;
    const id = setTimeout(() => setCleanHint(false), 3000);
    return () => clearTimeout(id);
  }, [cleanHint]);

  useEffect(() => () => unlockOrientation(), []);

  const live = link.phase === 'live';
  const stats = link.stats;
  const mon = link.monitorTelemetry;
  const torch = cam.controls.find((c) => c.key === 'torch');
  const zoom = cam.controls.find((c) => c.key === 'zoom');
  const alert = cameraAlert(cam, link);
  const tally = live && mon?.recording === true;

  const width = stats?.width ?? cam.actual?.width ?? null;
  const height = stats?.height ?? cam.actual?.height ?? null;
  const fps = stats?.fps ?? cam.actual?.fps ?? null;
  const statusLabel = live ? 'LIVE' : link.phase === 'reconnecting' ? 'RECONNECTING' : 'CONNECTING';

  const mine = sendCodecFamilies();
  const caps: CameraCapsMessage = {
    ...localCameraCaps(cam),
    codecs: link.monitorCodecs.length ? mine.filter((f) => link.monitorCodecs.includes(f)) : mine,
    codec: link.settings.codec,
    bitrateMode: link.settings.bitrateMode,
    priority: link.settings.priority,
  };

  const onCommand = useCallback(
    async (command: CameraCommand) => {
      if (command.name === 'setCodec') session.updateSettings({ codec: command.codec });
      else if (command.name === 'setBitrateMode') session.updateSettings({ bitrateMode: command.mode as BitrateMode });
      else if (command.name === 'setPriority') session.updateSettings({ priority: command.priority });
      else {
        // Work out what the user was choosing before the camera state changes underneath.
        const mode = command.name === 'setMode' ? { width: command.width, height: command.height, fps: command.fps } : null;
        const priority = mode ? modePriority(camera.store.get().requested, mode) : 'resolution';
        await runLocalCameraCommand(camera, command);
        if (mode) savePreferredMode(mode, priority);
      }
    },
    [camera, session],
  );

  const toggleLock = async () => {
    if (locked) {
      unlockOrientation();
      setLocked(false);
      return;
    }
    const result = await lockOrientation();
    if (result.ok) {
      setLocked(true);
      setLockMessage(null);
    } else {
      setLockMessage(result.message);
      setSheet('lock');
    }
  };

  const tap = () => {
    if (clean) setCleanHint(true);
    else if (chrome.visible && sheet === null && !zoomOpen) chrome.hide();
    else chrome.poke();
  };

  const showChrome = chrome.visible && !clean && !standby;

  return (
    <div className="absolute inset-0 bg-black" data-testid="stream-view" data-phase={link.phase}>
      <video
        ref={videoRef}
        className={cx('absolute inset-0 h-full w-full object-contain', cam.facing === 'user' && '-scale-x-100')}
        autoPlay
        playsInline
        muted
        disablePictureInPicture
        onClick={tap}
        data-testid="camera-preview"
      />
      {/* Catches taps where the letterboxed preview does not cover the screen. */}
      <button type="button" aria-label="Show controls" className="absolute inset-0 cursor-default" onClick={tap} tabIndex={-1} />

      {/* Tally: a red frame while the monitor is recording, visible even with the controls hidden. */}
      {tally && !standby && <div className="pointer-events-none absolute inset-0 z-10 border-2 border-rec" data-testid="tally" />}

      {!live && !standby && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center p-6">
          <div className="glass rounded-[12px] px-5 py-4">
            <div className="label mb-2 !text-[10px] !text-warn">{link.phase === 'reconnecting' ? 'Link lost' : 'Connecting'}</div>
            <div className="flex items-center gap-3">
              <Spinner />
              <span className="readout text-[12px] text-fg-2">
                {link.phase === 'reconnecting' ? 'Re-establishing the link to the monitor' : 'Setting up the video link'}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Status strip */}
      <div
        className={cx('pointer-events-none absolute inset-x-0 top-0 z-20 transition-opacity duration-200', showChrome ? 'opacity-100' : 'opacity-0')}
        data-testid="camera-hud"
      >
        <div className="pt-safe px-safe bg-gradient-to-b from-black/75 to-transparent pb-5">
          <div className="mx-2 mt-2 flex h-10 items-stretch overflow-x-auto rounded-[8px] border border-line bg-ink-1/80 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            <div className="flex shrink-0 items-center gap-2 px-3" data-testid="camera-status">
              <StatusDot tone={tally ? 'rec' : live ? 'ok' : 'warn'} blink={!live || tally} />
              <span className={cx('label !text-[9px]', tally ? '!text-rec' : live ? '!text-ok' : '!text-warn')}>{tally ? 'REC' : statusLabel}</span>
            </div>
            <Divider vertical />
            <Readout
              label="Res"
              testId="camera-res"
              value={width && height ? `${width}×${height}` : '—'}
              unit={width && height ? resolutionName(width, height) : undefined}
              className="self-center"
            />
            <Divider vertical />
            <Readout label="Fps" value={fps != null ? fps.toFixed(0) : '—'} className="self-center" />
            <Divider vertical />
            <Readout label="Rate" value={formatBitrate(stats?.bitrate)} className="self-center" />
            <Divider vertical />
            <Readout label="Codec" value={stats?.codecMime ? describeCodec(stats.codecMime, stats.codecFmtp) : '—'} className="self-center" />
            <Divider vertical />
            <div className="flex shrink-0 flex-col justify-center px-2.5 leading-none">
              <span className="label !text-[8px]">Link</span>
              <span className="mt-[3px] flex items-center gap-1.5">
                <SignalBars bars={barsFor(mon?.quality, live)} />
                <span className="readout text-[11px] text-fg">{pathShortLabel(stats?.path ?? null)}</span>
              </span>
            </div>
            {link.battery && (
              <>
                <Divider vertical />
                <Readout label="Batt" value={`${Math.round(link.battery.level * 100)}%`} className="self-center" />
              </>
            )}
          </div>
        </div>
      </div>

      {alert && !standby && !clean && (
        <div
          className="pointer-events-none absolute inset-x-0 z-20 flex justify-center px-3 transition-[top] duration-200"
          style={{ top: `calc(var(--sat) + ${showChrome ? 60 : 10}px)` }}
        >
          <div
            className={cx(
              'glass max-w-[560px] rounded-[8px] px-3 py-1.5 text-[12px] leading-snug',
              alert.tone === 'bad' ? '!border-bad/50 text-bad' : alert.tone === 'warn' ? '!border-warn/40 text-warn' : 'text-fg-2',
            )}
            role="status"
            data-testid="camera-alert"
          >
            {alert.text}
          </div>
        </div>
      )}

      {link.suggestion && !standby && !clean && (
        <div className="absolute inset-x-0 z-20 flex justify-center px-3" style={{ bottom: 'calc(var(--sab) + 84px)' }} data-testid="format-suggestion">
          <div className="glass flex max-w-[560px] flex-wrap items-center gap-x-3 gap-y-2 rounded-[10px] !border-warn/40 px-3 py-2">
            <span className="min-w-0 flex-1 text-[12px] leading-snug text-warn">{link.suggestion.text}</span>
            <Button
              size="sm"
              onClick={() => {
                const mode = link.suggestion!.mode;
                void camera.setMode(mode, 'resolution');
                savePreferredMode(mode);
              }}
            >
              Use {resolutionName(link.suggestion.mode.width, link.suggestion.mode.height)}
            </Button>
          </div>
        </div>
      )}

      {/* Controls */}
      <div
        className={cx('absolute inset-x-0 bottom-0 z-20 transition-opacity duration-200', showChrome ? 'opacity-100' : 'pointer-events-none opacity-0')}
        data-testid="camera-rail"
      >
        <div className="pb-safe px-safe bg-gradient-to-t from-black/85 to-transparent pt-6">
          {zoomOpen && zoom && zoom.min !== undefined && zoom.max !== undefined && (
            <div className="glass mx-2 mb-1.5 flex items-center gap-3 rounded-[10px] px-3 py-1">
              <span className="readout w-10 shrink-0 text-[12px] text-fg">{typeof zoom.value === 'number' ? `${zoom.value.toFixed(1)}×` : ''}</span>
              <Slider
                label="Zoom"
                min={zoom.min}
                max={zoom.max}
                step={zoom.step ?? 0.1}
                value={typeof zoom.value === 'number' ? zoom.value : zoom.min}
                onChange={(value) => camera.setControl('zoom', value)}
              />
            </div>
          )}
          <div className="mx-2 mb-2 flex items-center gap-0.5 overflow-x-auto rounded-[10px] border border-line bg-ink-1/85 p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {cam.devices.length > 1 && (
              <IconButton label="Switch front / rear camera" caption="Flip" onClick={() => void camera.flip()} disabled={cam.busy} data-testid="cam-flip">
                <Icon.SwitchCamera />
              </IconButton>
            )}
            {torch && (
              <IconButton label="Torch" caption="Torch" active={torch.value === true} onClick={() => camera.setControl('torch', torch.value !== true)} data-testid="cam-torch">
                <Icon.Torch />
              </IconButton>
            )}
            {zoom && (
              <IconButton label="Zoom" caption="Zoom" active={zoomOpen} onClick={() => setZoomOpen((v) => !v)} data-testid="cam-zoom">
                <Icon.Zoom />
              </IconButton>
            )}
            <IconButton label="Format, lens and stream settings" caption="Format" onClick={() => setSheet('controls')} data-testid="cam-format">
              <Icon.Sliders />
            </IconButton>
            <IconButton label="Rotation lock" caption="Lock" active={locked} onClick={() => void toggleLock()} data-testid="cam-lock">
              <Icon.Lock />
            </IconButton>

            <span className="mx-1">
              <Divider vertical />
            </span>

            <IconButton
              label="Clean screen: hide every overlay (for HDMI mirroring)"
              caption="Clean"
              onClick={() => {
                setClean(true);
                setCleanHint(true);
              }}
              data-testid="cam-clean"
            >
              <Icon.Screen />
            </IconButton>
            <IconButton label="Standby: blank the screen and keep streaming" caption="Standby" onClick={() => setStandby(true)} data-testid="cam-standby">
              <Icon.Standby />
            </IconButton>
            <IconButton label="Diagnostics" caption="Info" onClick={() => setSheet('info')} data-testid="cam-info">
              <Icon.Info />
            </IconButton>

            <span className="min-w-1 flex-1" />

            <IconButton label="Disconnect" caption="End" onClick={onExit} data-testid="cam-disconnect">
              <Icon.Power />
            </IconButton>
          </div>
        </div>
      </div>

      {clean && cleanHint && !standby && (
        <div className="absolute inset-x-0 z-30 flex justify-center" style={{ bottom: 'calc(var(--sab) + 24px)' }}>
          <Button size="sm" onClick={() => setClean(false)} data-testid="clean-exit">
            Exit clean screen
          </Button>
        </div>
      )}

      {standby && (
        <button
          type="button"
          className="absolute inset-0 z-40 flex cursor-default flex-col items-center justify-center gap-3 bg-black"
          onClick={() => setStandby(false)}
          aria-label="Wake the screen"
          data-testid="standby"
        >
          <span className="flex items-center gap-2">
            <StatusDot tone={tally ? 'rec' : live ? 'ok' : 'warn'} blink={!live || tally} />
            <span className={cx('label', tally ? '!text-rec' : live ? '!text-fg-3' : '!text-warn')}>
              {tally ? 'Recording on monitor' : live ? 'Streaming' : statusLabel}
            </span>
          </span>
          <span className="readout text-[11px] text-fg-4">
            {width && height ? `${width}×${height}` : ''}
            {fps != null ? ` · ${fps.toFixed(0)} fps` : ''}
            {stats?.bitrate != null ? ` · ${formatBitrate(stats.bitrate)}` : ''}
          </span>
          <span className="label mt-6 !text-fg-4">Tap to wake</span>
        </button>
      )}

      {sheet === 'controls' && (
        <Sheet title="Camera" onClose={() => setSheet(null)} testId="camera-controls-sheet">
          <CameraControls
            caps={caps}
            telemetry={{
              capture: cam.actual ? { w: cam.actual.width, h: cam.actual.height, fps: cam.actual.fps } : null,
              sent: stats?.width && stats.height ? { w: stats.width, h: stats.height, fps: stats.fps } : null,
              bitrate: stats?.bitrate ?? null,
              maxBitrate: link.maxBitrate,
              modeNotice: cam.modeNotice,
            }}
            onCommand={onCommand}
          />
          <div className="mt-4">
            <Button size="sm" variant="ghost" onClick={onGuide}>
              Connection guide
            </Button>
          </div>
        </Sheet>
      )}
      {sheet === 'info' && <CameraDiagnostics cam={cam} link={link} wakeLock={wakeLock} onClose={() => setSheet(null)} />}
      {sheet === 'lock' && (
        <Sheet title="Rotation lock" onClose={() => setSheet(null)} testId="lock-sheet">
          <p className="text-[13px] leading-relaxed text-fg-2">
            {lockMessage ?? 'This browser does not let web apps lock screen rotation.'} On iPhone and iPad that is a
            system rule for every browser, so CAMLINK cannot do it for you. This holds the framing steady instead:
          </p>
          <ol className="mt-3 space-y-2.5 text-[13px] leading-relaxed text-fg-2">
            <li className="flex gap-3">
              <span className="readout mt-[2px] text-[11px] text-fg-3">01</span>
              <span>
                Open Control Centre and turn on <span className="text-fg">Portrait Orientation Lock</span>. The picture
                then no longer flips when the phone tilts, for example when it points straight down.
              </span>
            </li>
            <li className="flex gap-3">
              <span className="readout mt-[2px] text-[11px] text-fg-3">02</span>
              <span>
                If the phone is mounted sideways, tap <span className="text-fg">Rotate</span> on the monitor to turn the
                picture upright. The camera still sends the full sensor frame, so no resolution is lost.
              </span>
            </li>
          </ol>
        </Sheet>
      )}
    </div>
  );
}
