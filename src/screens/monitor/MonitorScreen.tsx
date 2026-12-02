import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAutoHide, usePersistentState, useResource, useWakeLock } from '../../app/hooks';
import { navigate } from '../../app/router';
import { MonitorRecorder, saveRecording, type RecordingResult } from '../../lib/monitor/recorder';
import { enterFullscreen, exitFullscreen, isFullscreen, onFullscreenChange } from '../../lib/platform/fullscreen';
import { MonitorSession } from '../../lib/rtc/monitorSession';
import type { CameraCommand } from '../../lib/rtc/protocol';
import type { LinkAlert } from '../../lib/rtc/quality';
import { clamp, formatBytes, formatDuration } from '../../lib/util/misc';
import { useStore } from '../../lib/util/store';
import { Icon } from '../../ui/icons';
import { Button, Sheet, Spinner, cx } from '../../ui/primitives';
import { CameraControls } from '../shared/CameraControls';
import { ConnectionGuide } from '../shared/ConnectionGuide';
import { SettingsSheet } from '../shared/SettingsSheet';
import { HistogramPanel } from './HistogramPanel';
import { Hud, type RecordingInfo } from './Hud';
import { MonitorDiagnostics } from './MonitorDiagnostics';
import { PairingPanel } from './PairingPanel';
import { ToolOptionsSheet } from './ToolOptionsSheet';
import { ToolRail } from './ToolRail';
import { DEFAULT_TOOLS, Viewer, type ViewTools, type ViewerHandle } from './Viewer';
import { WiredInput } from './WiredInput';

type SheetName = 'options' | 'remote' | 'info' | 'settings' | 'guide';

export const TOOLS_STORAGE_KEY = 'camlink.monitor.tools';

/** Monitor role. Remounting the host (new key) builds a fresh session, e.g. after connection settings change. */
export function MonitorScreen() {
  const [epoch, setEpoch] = useState(0);
  const [mode, setMode] = useState<'link' | 'wired'>('link');
  if (mode === 'wired') return <WiredInput onClose={() => setMode('link')} />;
  return <MonitorHost key={epoch} onRestart={() => setEpoch((n) => n + 1)} onWiredInput={() => setMode('wired')} />;
}

/** Owns one MonitorSession for as long as it is mounted. */
function MonitorHost({ onRestart, onWiredInput }: { onRestart: () => void; onWiredInput: () => void }) {
  const session = useResource(
    () => {
      const next = new MonitorSession();
      void next.start();
      return next;
    },
    (value) => value.dispose(),
  );
  if (!session) return <div className="absolute inset-0 bg-black" />;
  return <MonitorLink session={session} onRestart={onRestart} onWiredInput={onWiredInput} />;
}

function MonitorLink({ session, onRestart, onWiredInput }: { session: MonitorSession; onRestart: () => void; onWiredInput: () => void }) {
  const state = useStore(session.store);
  const [tools, setTools] = usePersistentState<ViewTools>(TOOLS_STORAGE_KEY, DEFAULT_TOOLS);
  const [sheet, setSheet] = useState<SheetName | null>(null);
  const [videoSize, setVideoSize] = useState<{ width: number; height: number } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [fullscreen, setFullscreen] = useState(isFullscreen);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [recording, setRecording] = useState<RecordingInfo>({ recording: false, startedAt: 0, bytes: 0 });
  const [clip, setClip] = useState<RecordingResult | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const viewer = useRef<ViewerHandle | null>(null);
  const wakeLock = useWakeLock(true);

  const patchTools = useCallback((patch: Partial<ViewTools>) => setTools((prev) => ({ ...prev, ...patch })), [setTools]);

  // The picture stays on screen through a reconnect once it has been live; before that the pairing view explains what is happening.
  const inViewer = state.phase === 'live' || (state.phase === 'reconnecting' && state.everLive && !state.resuming);

  const chrome = useAutoHide(4000, sheet !== null || !inViewer || clip !== null);

  useEffect(() => onFullscreenChange(() => setFullscreen(isFullscreen())), []);

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(id);
  }, [toast]);

  // ---------- recording ----------

  const recorder = useMemo(
    () =>
      new MonitorRecorder(
        (status) => setRecording(status),
        (result) => setClip(result),
        (message) => setToast(message),
      ),
    [],
  );
  useEffect(() => () => recorder.dispose(), [recorder]);
  useEffect(() => {
    session.setRecording(recording.recording);
  }, [session, recording.recording]);

  const toggleRecord = async () => {
    if (recorder.isRecording) {
      const result = await recorder.stop();
      if (result) setClip(result);
      return;
    }
    const stream = state.stream;
    if (!stream || !state.hasVideo) {
      setToast('There is no picture to record yet.');
      return;
    }
    // Slightly above the incoming rate so the re-encode does not visibly lose detail.
    const incoming = state.stats?.bitrate ?? 8_000_000;
    recorder.start(stream, clamp(incoming * 1.25, 6_000_000, 30_000_000));
  };

  const saveClip = async () => {
    if (!clip) return;
    const outcome = await saveRecording(clip);
    if (outcome !== 'cancelled') setClip(null);
  };

  // ---------- actions ----------

  const toggleFullscreen = () => {
    void (isFullscreen() ? exitFullscreen() : enterFullscreen()).catch(() => setToast('Full screen is not available here.'));
  };

  const disconnect = () => {
    recorder.dispose();
    setRecording({ recording: false, startedAt: 0, bytes: 0 });
    void session.disconnect();
  };

  const exit = () => {
    recorder.dispose();
    session.leave();
    void exitFullscreen().catch(() => undefined);
    navigate('/');
  };

  const sendCommand = useCallback((command: CameraCommand) => session.sendCommand(command), [session]);
  const getVideo = useCallback(() => viewer.current?.video() ?? null, []);

  // Without a wake lock (older iOS, or a Home Screen app before iOS 18.4) the display may dim mid-shot.
  // Wait a few seconds before saying so: the lock is requested asynchronously.
  const [wakeGraceOver, setWakeGraceOver] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setWakeGraceOver(true), 4000);
    return () => clearTimeout(id);
  }, []);
  const sleepRisk = wakeGraceOver && !wakeLock.held;

  // Important warnings stay visible; informational ones follow the rest of the chrome.
  const infoAlert: LinkAlert | undefined =
    state.alerts[0] ??
    (sleepRisk
      ? { id: 'wake', level: 'info', text: 'This browser did not grant a screen wake lock. Set Auto-Lock to Never in Settings while monitoring.' }
      : undefined);
  const alert: LinkAlert | undefined = state.alerts.find((a) => a.level !== 'info') ?? (chrome.visible ? infoAlert : undefined);

  const sheets = (
    <>
      {sheet === 'options' && <ToolOptionsSheet tools={tools} onChange={patchTools} onClose={() => setSheet(null)} />}
      {sheet === 'remote' && (
        <Sheet title="Camera remote" onClose={() => setSheet(null)} testId="remote-sheet">
          {state.cameraCaps && state.channelOpen ? (
            <CameraControls caps={state.cameraCaps} telemetry={state.cameraTelemetry} onCommand={sendCommand} />
          ) : (
            <p className="text-[13px] leading-relaxed text-fg-2">The camera is not connected, so it cannot be controlled right now.</p>
          )}
        </Sheet>
      )}
      {sheet === 'info' && <MonitorDiagnostics state={state} wakeLock={wakeLock} onClose={() => setSheet(null)} />}
      {sheet === 'settings' && (
        <SettingsSheet
          onClose={() => setSheet(null)}
          onChanged={() => {
            setSheet(null);
            onRestart();
          }}
        />
      )}
      {sheet === 'guide' && <ConnectionGuide onClose={() => setSheet(null)} />}
    </>
  );

  if (!inViewer) {
    return (
      <div className="absolute inset-0">
        <PairingPanel
          state={state}
          awake={wakeLock.held}
          onNewCode={() => void session.repair()}
          onGuide={() => setSheet('guide')}
          onSettings={() => setSheet('settings')}
          onDiagnostics={() => setSheet('info')}
          onWiredInput={onWiredInput}
          onExit={exit}
        />
        {state.notice && <Toast text={state.notice} onDismiss={() => session.dismissNotice()} />}
        {sheets}
      </div>
    );
  }

  const live = state.phase === 'live';
  const cam = state.cameraTelemetry;
  const cameraPaused = live && state.cameraAlive && cam != null && (!cam.visible || cam.interrupted);
  const cameraSilent = live && state.channelOpen && !state.cameraAlive;

  return (
    <div className="absolute inset-0 bg-black" data-testid="monitor-live" data-phase={state.phase} data-has-video={state.hasVideo}>
      <Viewer
        ref={viewer}
        stream={state.stream}
        tools={tools}
        onTap={() => (chrome.visible && sheet === null ? chrome.hide() : chrome.poke())}
        onInteract={() => undefined}
        onZoomChange={setZoom}
        onVideoSize={setVideoSize}
        onPlaying={() => session.noteVideoPlaying()}
        onFrameLatency={(value) => session.noteFrameLatency(value)}
        onAutoplayBlocked={setAutoplayBlocked}
      />

      {tools.histogram && state.hasVideo && <HistogramPanel getVideo={getVideo} raised={chrome.visible} />}

      {/* Centre-screen state. Only shown when there is something the operator must know. */}
      {!live && state.switchingCodec && state.reconnectAttempt === 0 && (
        <CenterCard tone="warn" title="Changing codec" testId="overlay-codec">
          <div className="flex items-center gap-3">
            <Spinner />
            <span className="readout text-[12px] text-fg-2">Renegotiating the link with the camera</span>
          </div>
        </CenterCard>
      )}
      {!live && !(state.switchingCodec && state.reconnectAttempt === 0) && (
        <CenterCard tone="warn" title="Signal lost" testId="overlay-reconnecting">
          <div className="flex items-center gap-3">
            <Spinner />
            <span className="readout text-[12px] text-fg-2">
              Reconnecting{state.reconnectAttempt > 1 ? ` · attempt ${state.reconnectAttempt}` : ''}
            </span>
          </div>
          {state.problem && (
            <p className="mt-3 max-w-xs text-[12.5px] leading-relaxed text-fg-2">
              <span className="text-fg">{state.problem.title}.</span> {state.problem.detail}
            </p>
          )}
          <div className="mt-4 flex gap-2">
            <Button size="sm" onClick={disconnect}>
              Re-pair
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setSheet('info')}>
              Diagnostics
            </Button>
          </div>
        </CenterCard>
      )}
      {cameraPaused && (
        <CenterCard tone="bad" title="Camera paused" testId="overlay-paused">
          <p className="max-w-xs text-[12.5px] leading-relaxed text-fg-2">
            {cam?.visible
              ? 'iOS interrupted the camera (a call, Siri or another app). It resumes when the interruption ends.'
              : 'CAMLINK is in the background on the iPhone. iOS stops the camera until the app is in front again.'}
          </p>
        </CenterCard>
      )}
      {cameraSilent && !cameraPaused && (
        <CenterCard tone="warn" title="Camera not responding" testId="overlay-silent">
          <p className="max-w-xs text-[12.5px] leading-relaxed text-fg-2">
            The link is up but the camera app has gone quiet. Check that CAMLINK is open and in front on the iPhone.
          </p>
        </CenterCard>
      )}
      {live && !state.hasVideo && !cameraPaused && !cameraSilent && !autoplayBlocked && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center" data-testid="overlay-waiting">
          <div className="flex flex-col items-center gap-3">
            <Spinner />
            <span className="label">Waiting for the first frame</span>
          </div>
        </div>
      )}
      {autoplayBlocked && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/60">
          <Button
            variant="primary"
            size="lg"
            onClick={() => {
              viewer.current?.play();
              setAutoplayBlocked(false);
            }}
            data-testid="tap-to-play"
          >
            Tap to start the picture
          </Button>
        </div>
      )}

      <Hud state={state} videoSize={videoSize} recording={recording} visible={chrome.visible || tools.pinHud} />

      {alert && (
        <div
          className="pointer-events-none absolute inset-x-0 z-20 flex justify-center px-4 transition-[top] duration-200"
          style={{ top: `calc(var(--sat) + ${chrome.visible || tools.pinHud ? 60 : 10}px)` }}
        >
          <div
            className={cx(
              'glass max-w-[640px] rounded-[8px] px-3 py-1.5 text-[12px] leading-snug',
              alert.level === 'bad' ? '!border-bad/50 text-bad' : alert.level === 'warn' ? '!border-warn/40 text-warn' : 'text-fg-2',
            )}
            data-testid="alert-banner"
            role="status"
          >
            {alert.text}
          </div>
        </div>
      )}

      <ToolRail
        tools={tools}
        onChange={patchTools}
        visible={chrome.visible}
        recording={recording.recording}
        fullscreen={fullscreen}
        zoomed={zoom > 1.05}
        remote
        onResetZoom={() => viewer.current?.resetZoom()}
        onRecord={() => void toggleRecord()}
        onFullscreen={toggleFullscreen}
        onOptions={() => setSheet('options')}
        onRemote={() => setSheet('remote')}
        onInfo={() => setSheet('info')}
        onDisconnect={disconnect}
      />

      {clip && <ClipCard clip={clip} onSave={() => void saveClip()} onDiscard={() => setClip(null)} />}
      {(toast ?? state.notice) && (
        <Toast
          text={(toast ?? state.notice)!}
          onDismiss={() => {
            setToast(null);
            session.dismissNotice();
          }}
        />
      )}
      {sheets}
    </div>
  );
}

export function CenterCard({
  title,
  tone,
  children,
  testId,
}: {
  title: string;
  tone: 'warn' | 'bad';
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center p-6" data-testid={testId}>
      <div className="glass pointer-events-auto rounded-[12px] px-5 py-4">
        <div className={cx('label mb-2 !text-[10px]', tone === 'bad' ? '!text-bad' : '!text-warn')}>{title}</div>
        {children}
      </div>
    </div>
  );
}

export function Toast({ text, onDismiss }: { text: string; onDismiss: () => void }) {
  return (
    <div className="absolute inset-x-0 z-30 flex justify-center px-4" style={{ bottom: 'calc(var(--sab) + 84px)' }}>
      <button
        type="button"
        onClick={onDismiss}
        className="glass animate-fade-in max-w-[560px] rounded-[8px] px-3.5 py-2 text-left text-[12.5px] leading-snug text-fg"
        data-testid="toast"
      >
        {text}
      </button>
    </div>
  );
}

export function ClipCard({ clip, onSave, onDiscard }: { clip: RecordingResult; onSave: () => void; onDiscard: () => void }) {
  return (
    <div className="absolute inset-x-0 z-30 flex justify-center px-4" style={{ bottom: 'calc(var(--sab) + 84px)' }} data-testid="clip-card">
      <div className="glass animate-fade-in w-full max-w-[420px] rounded-[10px] p-3.5">
        <div className="flex items-center justify-between">
          <span className="label !text-fg">Clip ready</span>
          <span className="readout text-[12px] text-fg-2">
            {formatDuration(clip.durationMs / 1000)} · {formatBytes(clip.blob.size)}
          </span>
        </div>
        {clip.endedBecause && <p className="mt-2 text-[12px] leading-snug text-warn">Recording stopped: {clip.endedBecause}</p>}
        <p className="mt-2 text-[11.5px] leading-relaxed text-fg-3">
          This is a proxy recording of what the monitor received, re-encoded by the browser. It is a reference clip,
          not a camera original.
        </p>
        <div className="mt-3 flex gap-2">
          <Button variant="primary" size="sm" onClick={onSave} data-testid="clip-save">
            <Icon.Download size={15} /> Save
          </Button>
          <Button variant="ghost" size="sm" onClick={onDiscard}>
            Discard
          </Button>
        </div>
      </div>
    </div>
  );
}
