import { useCallback, useEffect, useRef, useState } from 'react';
import { useResource } from '../../app/hooks';
import { navigate, useRoute } from '../../app/router';
import { CameraController, SCAN_MODE } from '../../lib/camera/controller';
import { chooseStreamMode, savePreferredMode } from '../../lib/camera/preferences';
import { checkCompatibility, env } from '../../lib/platform/env';
import { CameraSession } from '../../lib/rtc/cameraSession';
import { loadResumableSession } from '../../lib/rtc/sessionStore';
import { createLogger } from '../../lib/util/log';
import { useStore } from '../../lib/util/store';
import { Icon } from '../../ui/icons';
import { Button, Notice, Spinner } from '../../ui/primitives';
import { ConnectionGuide } from '../shared/ConnectionGuide';
import { Scanner } from './Scanner';
import { StreamView } from './StreamView';

const log = createLogger('camera-ui');

interface Parts {
  camera: CameraController;
  session: CameraSession;
}

/** Camera role: owns the camera and its link for as long as the screen is open. */
export function CameraScreen() {
  const route = useRoute();
  // The pairing token from a scanned link. Captured once, then removed from the address bar.
  const [token] = useState(() => route.params.get('p'));
  const parts = useResource<Parts>(
    () => {
      const camera = new CameraController(SCAN_MODE);
      return { camera, session: new CameraSession(camera, savePreferredMode) };
    },
    (value) => {
      value.session.dispose();
      value.camera.dispose();
    },
  );

  useEffect(() => {
    if (token) navigate('/camera', { replace: true });
  }, [token]);

  if (!parts) return <div className="absolute inset-0 bg-black" />;
  return <CameraFlow camera={parts.camera} session={parts.session} token={token} />;
}

function CameraFlow({ camera, session, token }: Parts & { token: string | null }) {
  const cam = useStore(camera.store);
  const link = useStore(session.store);
  const [started, setStarted] = useState(false);
  const [guide, setGuide] = useState(false);
  const [hasToken, setHasToken] = useState(token !== null);
  const pendingToken = useRef(token);
  const startedRef = useRef(false);
  const issues = checkCompatibility('camera');
  const blockers = issues.filter((i) => i.severity === 'blocker');

  /** Once paired, switch from the quick scanning format to the format chosen for streaming. */
  const enterStreamMode = useCallback(async () => {
    const { mode, priority } = chooseStreamMode(camera.store.get());
    log.info(`stream format ${mode.width}×${mode.height}@${mode.fps}, ${priority} first`);
    await camera.setMode(mode, priority);
  }, [camera]);

  const join = useCallback(
    async (text: string) => {
      // The codec is negotiated during pairing, so the session must know the streaming format first.
      session.setPlannedMode(chooseStreamMode(camera.store.get()).mode);
      const ok = await session.join(text);
      if (ok) await enterStreamMode();
      return ok;
    },
    [camera, session, enterStreamMode],
  );

  const start = useCallback(async () => {
    if (startedRef.current) return;
    startedRef.current = true;
    setStarted(true);
    const ok = await camera.start({ mode: SCAN_MODE, facing: 'environment' });
    if (!ok) {
      startedRef.current = false;
      return;
    }
    const scanned = pendingToken.current;
    pendingToken.current = null;
    setHasToken(false);
    if (scanned) {
      await join(scanned);
    } else {
      session.setPlannedMode(chooseStreamMode(camera.store.get()).mode);
      if (await session.tryResume()) await enterStreamMode();
    }
  }, [camera, session, join, enterStreamMode]);

  // Go straight to the camera when the intent is already clear: a pairing link was just opened
  // (the code was scanned with the phone's Camera app), a session is waiting to be resumed after
  // a reload, or the browser already holds camera permission.
  const blocked = blockers.length > 0;
  useEffect(() => {
    if (blocked) return;
    if (pendingToken.current || loadResumableSession('camera')) {
      void start();
      return;
    }
    let cancelled = false;
    const permissions = navigator.permissions as Permissions | undefined;
    permissions
      ?.query({ name: 'camera' as PermissionName })
      .then((status) => {
        if (!cancelled && status.state === 'granted') void start();
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [blocked, start]);

  const exit = () => {
    void session.disconnect().finally(() => navigate('/'));
  };

  const overlay = guide ? <ConnectionGuide onClose={() => setGuide(false)} /> : null;

  if (!started || cam.status === 'idle' || cam.status === 'error') {
    const standalone = env().standalone;
    return (
      <div className="absolute inset-0 flex flex-col bg-ink-0" data-testid="camera-intro">
        <header className="pt-safe px-safe flex shrink-0 items-center justify-between border-b border-line">
          <div className="flex h-12 items-center gap-3 pl-2">
            <button type="button" aria-label="Back" onClick={() => navigate('/')} className="flex h-10 w-10 items-center justify-center rounded-md text-fg-2 active:bg-fg/10">
              <Icon.ChevronLeft size={18} />
            </button>
            <span className="label !text-[10px] !text-fg">Camlink</span>
            <span className="label">Camera</span>
          </div>
          <div className="pr-2">
            <Button size="sm" variant="ghost" onClick={() => setGuide(true)}>
              Guide
            </Button>
          </div>
        </header>
        <div className="scroll-y px-safe min-h-0 flex-1">
          <div className="mx-auto flex min-h-full w-full max-w-md flex-col justify-center gap-5 px-6 py-8">
            <div>
              <h1 className="text-[24px] font-medium leading-tight tracking-[-0.01em]">Use this device as the camera</h1>
              <p className="mt-3 text-[14px] leading-relaxed text-fg-2">
                CAMLINK needs the camera to scan the monitor’s pairing code and then to send the picture. Video goes
                straight to your monitor, device to device. Nothing is uploaded or stored.
              </p>
            </div>

            {blockers.map((issue) => (
              <Notice key={issue.id} tone="bad" title={issue.title}>
                {issue.detail}
              </Notice>
            ))}
            {issues
              .filter((i) => i.severity === 'warning')
              .map((issue) => (
                <Notice key={issue.id} tone="warn" title={issue.title}>
                  {issue.detail}
                </Notice>
              ))}

            {cam.status === 'error' && cam.error && (
              <div data-testid="camera-error">
                <Notice tone="bad" title={cam.error.title}>
                  {cam.error.detail}
                  {standalone && cam.error.code !== 'denied' && (
                    <span className="mt-1 block">
                      Home Screen apps on iOS sometimes lose the camera. Close CAMLINK completely and reopen it, or open
                      it in Safari instead.
                    </span>
                  )}
                </Notice>
              </div>
            )}

            {hasToken && cam.status !== 'error' && (
              <Notice tone="ok" title="Pairing code received">
                Allow the camera and CAMLINK connects to the monitor straight away.
              </Notice>
            )}

            <Button variant="primary" size="lg" block disabled={blockers.length > 0 || cam.status === 'starting'} onClick={() => void start()} data-testid="enable-camera">
              {cam.status === 'starting' ? <Spinner /> : cam.status === 'error' ? 'Try again' : 'Enable camera'}
            </Button>

            <ul className="space-y-2 text-[12.5px] leading-relaxed text-fg-3">
              <li>Keep CAMLINK open and in front while shooting. iOS stops the camera when the app is in the background or the phone is locked.</li>
              <li>The screen stays awake by itself while the camera is live. Use Standby to blank it and save power.</li>
            </ul>
          </div>
        </div>
        {overlay}
      </div>
    );
  }

  if (cam.status === 'starting' && !cam.stream) {
    return (
      <div className="absolute inset-0 flex items-center justify-center bg-black">
        <div className="flex flex-col items-center gap-3">
          <Spinner />
          <span className="label">Starting the camera</span>
        </div>
      </div>
    );
  }

  if (link.phase === 'idle' || link.phase === 'joining') {
    return (
      <>
        <Scanner
          camera={camera}
          link={link}
          onCode={join}
          onDismissFailure={() => session.clearJoinFailure()}
          onGuide={() => setGuide(true)}
          onExit={() => navigate('/')}
        />
        {overlay}
      </>
    );
  }

  return (
    <>
      <StreamView camera={camera} session={session} cam={cam} link={link} onGuide={() => setGuide(true)} onExit={exit} />
      {overlay}
    </>
  );
}
