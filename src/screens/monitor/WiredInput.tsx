import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAutoHide, usePersistentState, useWakeLock } from '../../app/hooks';
import { CameraController } from '../../lib/camera/controller';
import { localCameraCaps, runLocalCameraCommand } from '../../lib/camera/localCommands';
import { MonitorRecorder, saveRecording, type RecordingResult } from '../../lib/monitor/recorder';
import { enterFullscreen, exitFullscreen, isFullscreen, onFullscreenChange } from '../../lib/platform/fullscreen';
import type { CameraCapsMessage, CameraCommand } from '../../lib/rtc/protocol';
import { formatBytes, formatDuration, resolutionName } from '../../lib/util/misc';
import { useStore } from '../../lib/util/store';
import { Button, Divider, Notice, Readout, Sheet, Spinner, StatusDot, cx } from '../../ui/primitives';
import { CameraControls } from '../shared/CameraControls';
import { ConnectionGuide } from '../shared/ConnectionGuide';
import { HistogramPanel } from './HistogramPanel';
import type { RecordingInfo } from './Hud';
import { ClipCard, TOOLS_STORAGE_KEY, Toast } from './MonitorScreen';
import { ToolOptionsSheet } from './ToolOptionsSheet';
import { ToolRail } from './ToolRail';
import { DEFAULT_TOOLS, Viewer, type ViewTools, type ViewerHandle } from './Viewer';

/**
 * Wired input: shows a capture device attached to this device (for example a
 * USB HDMI capture adapter on an iPad) with all the monitoring tools.
 * No network and no WebRTC are involved; the picture comes straight from the
 * capture hardware.
 */
export function WiredInput({ onClose }: { onClose: () => void }) {
  const [controller, setController] = useState<CameraController | null>(null);

  useEffect(() => {
    // Capture adapters usually deliver 1080p60; the read-back shows what this one really gives.
    const next = new CameraController({ width: 1920, height: 1080, fps: 60 });
    setController(next);
    void next.start({ facing: 'unknown' });
    return () => {
      next.dispose();
      setController(null);
    };
  }, []);

  if (!controller) return <div className="absolute inset-0 bg-black" />;
  return <WiredView controller={controller} onClose={onClose} />;
}

function WiredView({ controller, onClose }: { controller: CameraController; onClose: () => void }) {
  const cam = useStore(controller.store);
  const [tools, setTools] = usePersistentState<ViewTools>(TOOLS_STORAGE_KEY, DEFAULT_TOOLS);
  const [sheet, setSheet] = useState<'options' | 'source' | 'guide' | null>(null);
  const [zoom, setZoom] = useState(1);
  const [fps, setFps] = useState<number | null>(null);
  const [videoSize, setVideoSize] = useState<{ width: number; height: number } | null>(null);
  const [fullscreen, setFullscreen] = useState(isFullscreen);
  const [recording, setRecording] = useState<RecordingInfo>({ recording: false, startedAt: 0, bytes: 0 });
  const [clip, setClip] = useState<RecordingResult | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const viewer = useRef<ViewerHandle | null>(null);
  useWakeLock(true);
  const live = cam.status === 'live' && cam.stream !== null;
  const chrome = useAutoHide(4000, sheet !== null || !live || clip !== null);

  const patchTools = useCallback((patch: Partial<ViewTools>) => setTools((prev) => ({ ...prev, ...patch })), [setTools]);
  useEffect(() => onFullscreenChange(() => setFullscreen(isFullscreen())), []);
  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(id);
  }, [toast]);

  const recorder = useMemo(() => new MonitorRecorder(setRecording, setClip, setToast), []);
  useEffect(() => () => recorder.dispose(), [recorder]);

  const toggleRecord = async () => {
    if (recorder.isRecording) {
      const result = await recorder.stop();
      if (result) setClip(result);
    } else if (cam.stream) {
      recorder.start(cam.stream, 16_000_000);
    }
  };

  const caps: CameraCapsMessage = {
    ...localCameraCaps(cam),
    codecs: [],
    codec: 'auto',
    bitrateMode: 'max',
    priority: 'detail',
  };
  const onCommand = useCallback(
    async (command: CameraCommand) => {
      await runLocalCameraCommand(controller, command);
    },
    [controller],
  );
  const getVideo = useCallback(() => viewer.current?.video() ?? null, []);
  const close = () => {
    recorder.dispose();
    void exitFullscreen().catch(() => undefined);
    onClose();
  };

  const width = videoSize?.width ?? cam.actual?.width ?? null;
  const height = videoSize?.height ?? cam.actual?.height ?? null;

  return (
    <div className="absolute inset-0 bg-black" data-testid="wired-input-view">
      <Viewer
        ref={viewer}
        stream={cam.stream}
        tools={tools}
        onTap={() => (chrome.visible && sheet === null ? chrome.hide() : chrome.poke())}
        onZoomChange={setZoom}
        onVideoSize={setVideoSize}
        onPresentedFps={setFps}
      />
      {tools.histogram && live && <HistogramPanel getVideo={getVideo} raised={chrome.visible} />}

      {!live && (
        <div className="absolute inset-0 z-10 flex items-center justify-center p-6">
          <div className="w-full max-w-sm">
            {cam.status === 'error' && cam.error ? (
              <Notice
                tone="bad"
                title={cam.error.title}
                action={
                  <div className="flex gap-2">
                    <Button size="sm" onClick={() => void controller.start({ facing: 'unknown' })}>
                      Try again
                    </Button>
                    <Button size="sm" variant="ghost" onClick={close}>
                      Back
                    </Button>
                  </div>
                }
              >
                {cam.error.detail}
              </Notice>
            ) : (
              <div className="flex flex-col items-center gap-3">
                <Spinner />
                <span className="label">Opening the capture device</span>
              </div>
            )}
          </div>
        </div>
      )}

      <div
        className={cx(
          'pointer-events-none absolute inset-x-0 top-0 z-20 transition-opacity duration-200',
          chrome.visible || tools.pinHud ? 'opacity-100' : 'opacity-0',
        )}
      >
        <div className="pt-safe px-safe bg-gradient-to-b from-black/75 to-transparent pb-5">
          <div className="mx-2 mt-2 flex h-10 items-stretch overflow-x-auto rounded-[8px] border border-line bg-ink-1/80 [scrollbar-width:none]">
            <div className="flex shrink-0 items-center gap-2 px-3">
              <StatusDot tone={live ? 'ok' : 'warn'} blink={!live} />
              <span className={cx('label !text-[9px]', live ? '!text-ok' : '!text-warn')}>Wired input</span>
            </div>
            <Divider vertical />
            <Readout label="Res" value={width && height ? `${width}×${height}` : '—'} unit={width && height ? resolutionName(width, height) : undefined} className="self-center" />
            <Divider vertical />
            <Readout label="Fps" value={fps != null ? fps.toFixed(0) : '—'} className="self-center" />
            <Divider vertical />
            <Readout label="Path" value="Capture device · no network" className="self-center" />
            {recording.recording && (
              <>
                <Divider vertical />
                <div className="flex shrink-0 items-center gap-2 px-3">
                  <StatusDot tone="rec" blink />
                  <span className="readout text-[12px] text-rec">REC {formatDuration((Date.now() - recording.startedAt) / 1000)}</span>
                  <span className="readout text-[10px] text-fg-3">{formatBytes(recording.bytes)}</span>
                </div>
              </>
            )}
            <span className="min-w-2 flex-1" />
            {cam.deviceLabel && (
              <div className="hidden shrink-0 items-center px-3 md:flex">
                <span className="label truncate">{cam.deviceLabel}</span>
              </div>
            )}
          </div>
        </div>
      </div>

      {cam.modeNotice && live && (
        <div className="pointer-events-none absolute inset-x-0 z-20 flex justify-center px-4" style={{ top: 'calc(var(--sat) + 60px)' }}>
          <div className="glass max-w-[640px] rounded-[8px] !border-warn/40 px-3 py-1.5 text-[12px] leading-snug text-warn">{cam.modeNotice}</div>
        </div>
      )}

      <ToolRail
        tools={tools}
        onChange={patchTools}
        visible={chrome.visible}
        recording={recording.recording}
        fullscreen={fullscreen}
        zoomed={zoom > 1.05}
        remote={false}
        onResetZoom={() => viewer.current?.resetZoom()}
        onRecord={() => void toggleRecord()}
        onFullscreen={() => void (isFullscreen() ? exitFullscreen() : enterFullscreen()).catch(() => setToast('Full screen is not available here.'))}
        onOptions={() => setSheet('options')}
        onRemote={() => undefined}
        onInfo={() => setSheet('source')}
        onDisconnect={close}
      />

      {clip && (
        <ClipCard
          clip={clip}
          onSave={() => void saveRecording(clip).then((outcome) => outcome !== 'cancelled' && setClip(null))}
          onDiscard={() => setClip(null)}
        />
      )}
      {toast && <Toast text={toast} onDismiss={() => setToast(null)} />}

      {sheet === 'options' && <ToolOptionsSheet tools={tools} onChange={patchTools} onClose={() => setSheet(null)} />}
      {sheet === 'guide' && <ConnectionGuide onClose={() => setSheet(null)} />}
      {sheet === 'source' && (
        <Sheet title="Wired input" onClose={() => setSheet(null)} testId="wired-source-sheet">
          <p className="mb-3 text-[12.5px] leading-relaxed text-fg-2">
            Pick the capture device and its format. On an iPad (iPadOS 17 or later, USB-C) a USB HDMI capture adapter
            appears in this list as a camera.
          </p>
          <CameraControls
            caps={caps}
            telemetry={{
              capture: cam.actual ? { w: cam.actual.width, h: cam.actual.height, fps: cam.actual.fps } : null,
              sent: null,
              bitrate: null,
              maxBitrate: null,
              modeNotice: cam.modeNotice,
            }}
            onCommand={onCommand}
            captureOnly
          />
          <div className="mt-4">
            <Button size="sm" variant="ghost" onClick={() => setSheet('guide')}>
              How to wire it up
            </Button>
          </div>
        </Sheet>
      )}
    </div>
  );
}
