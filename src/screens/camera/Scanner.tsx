import { useEffect, useRef, useState } from 'react';
import { useLatest } from '../../app/hooks';
import type { CameraController } from '../../lib/camera/controller';
import { QrScanLoop } from '../../lib/camera/qrScan';
import type { CameraLinkState } from '../../lib/rtc/cameraSession';
import { extractPairingToken } from '../../lib/signaling/pairing';
import { useStore } from '../../lib/util/store';
import { Icon } from '../../ui/icons';
import { Button, IconButton, Notice, Sheet, Spinner, cx } from '../../ui/primitives';

interface Props {
  camera: CameraController;
  link: CameraLinkState;
  /** Called with the scanned or pasted text. Resolves true when pairing succeeded. */
  onCode: (text: string) => Promise<boolean>;
  onDismissFailure: () => void;
  onGuide: () => void;
  onExit: () => void;
}

/**
 * Viewfinder that looks for the monitor's pairing code. It reads the camera
 * stream that is about to be transmitted, so pairing needs no second
 * permission prompt and the hand-over to streaming is instant.
 */
export function Scanner({ camera, link, onCode, onDismissFailure, onGuide, onExit }: Props) {
  const cam = useStore(camera.store);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const loopRef = useRef<QrScanLoop | null>(null);
  const handling = useRef(false);
  const lastForeign = useRef(0);
  const [foreign, setForeign] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasted, setPasted] = useState('');
  const onCodeRef = useLatest(onCode);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.srcObject = cam.stream;
    if (cam.stream) void video.play().catch(() => undefined);
  }, [cam.stream]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const loop = new QrScanLoop(video, (hit) => {
      if (handling.current) return;
      if (!extractPairingToken(hit.text)) {
        // Some other QR code is in view. Say so, but keep looking.
        const now = Date.now();
        if (now - lastForeign.current > 1500) {
          lastForeign.current = now;
          setForeign(true);
          setTimeout(() => setForeign(false), 2500);
        }
        return;
      }
      handling.current = true;
      loop.pause();
      void onCodeRef.current(hit.text).then((ok) => {
        if (ok) return;
        // Leave the explanation up for a moment, then resume scanning on its own.
        setTimeout(() => {
          handling.current = false;
          loop.start();
        }, 2600);
      });
    });
    loopRef.current = loop;
    loop.start();
    return () => {
      loop.stop();
      loopRef.current = null;
    };
  }, [onCodeRef]);

  const torch = cam.controls.find((c) => c.key === 'torch');
  const joining = link.phase === 'joining';

  const submitPaste = async (text: string) => {
    if (!text.trim() || handling.current) return;
    handling.current = true;
    loopRef.current?.pause();
    setPasteOpen(false);
    const ok = await onCodeRef.current(text);
    if (!ok) {
      handling.current = false;
      loopRef.current?.start();
    }
  };

  const pasteFromClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      setPasted(text);
    } catch {
      /* clipboard read not permitted; the field stays editable */
    }
  };

  return (
    <div className="absolute inset-0 bg-black" data-testid="scanner">
      <video
        ref={videoRef}
        className={cx('absolute inset-0 h-full w-full object-cover', cam.facing === 'user' && '-scale-x-100')}
        autoPlay
        playsInline
        muted
        disablePictureInPicture
        data-testid="scanner-video"
      />

      {/* Reticle */}
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
        <div className="relative aspect-square w-[min(68vw,68vh,340px)]">
          {(['left-0 top-0 border-l border-t', 'right-0 top-0 border-r border-t', 'left-0 bottom-0 border-l border-b', 'right-0 bottom-0 border-r border-b'] as const).map(
            (pos) => (
              <span key={pos} className={cx('absolute h-7 w-7 border-white/90', pos)} />
            ),
          )}
        </div>
      </div>

      <div className="pt-safe px-safe absolute inset-x-0 top-0 bg-gradient-to-b from-black/80 to-transparent pb-8">
        <div className="flex h-12 items-center justify-between px-2">
          <button type="button" aria-label="Back" onClick={onExit} className="flex h-10 w-10 items-center justify-center rounded-md text-fg active:bg-fg/10">
            <Icon.ChevronLeft size={18} />
          </button>
          <span className="label !text-[10px] !text-fg">Scan the monitor’s code</span>
          <Button size="sm" variant="ghost" onClick={onGuide}>
            Guide
          </Button>
        </div>
      </div>

      <div className="pb-safe px-safe absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 to-transparent pt-10">
        <div className="mx-auto flex max-w-md flex-col gap-3 px-4 pb-4">
          {joining && (
            <div className="glass flex items-center gap-3 rounded-[8px] px-3 py-2.5" data-testid="joining">
              <Spinner />
              <span className="text-[13px] text-fg">Code found. Pairing with the monitor…</span>
            </div>
          )}
          {link.joinFailure && !joining && (
            <div data-testid="join-failure">
              <Notice
                tone="bad"
                title={link.joinFailure.title}
                action={
                  <Button size="sm" onClick={onDismissFailure}>
                    Scan again
                  </Button>
                }
              >
                {link.joinFailure.detail}
              </Notice>
            </div>
          )}
          {link.notice && !link.joinFailure && !joining && <Notice tone="info">{link.notice}</Notice>}
          {foreign && !joining && !link.joinFailure && <Notice tone="warn">That is not a CAMLINK pairing code.</Notice>}
          {!joining && !link.joinFailure && !foreign && !link.notice && (
            <p className="text-center text-[13px] leading-relaxed text-fg-2">
              On the other device open CAMLINK, choose <span className="text-fg">Monitor</span>, and point this camera at
              the code it shows.
            </p>
          )}
          <div className="flex items-center justify-center gap-2">
            {torch && (
              <IconButton label="Torch" caption="Torch" active={torch.value === true} onClick={() => camera.setControl('torch', torch.value !== true)}>
                <Icon.Torch />
              </IconButton>
            )}
            {cam.devices.length > 1 && (
              <IconButton label="Switch front / rear camera" caption="Flip" onClick={() => void camera.flip()} disabled={cam.busy}>
                <Icon.SwitchCamera />
              </IconButton>
            )}
            <IconButton label="Paste a pairing link" caption="Paste" onClick={() => setPasteOpen(true)} data-testid="paste-open">
              <Icon.Paste />
            </IconButton>
          </div>
        </div>
      </div>

      {pasteOpen && (
        <Sheet title="Pair with a link" onClose={() => setPasteOpen(false)} testId="paste-sheet">
          <p className="mb-3 text-[12.5px] leading-relaxed text-fg-2">
            If the code cannot be scanned, tap “Copy link” on the monitor, send the link to this device, and paste it
            here.
          </p>
          <textarea
            className="selectable h-24 w-full resize-none rounded-[6px] border border-line-2 bg-ink-1 px-2.5 py-2 font-mono text-[12px] leading-relaxed text-fg outline-none focus:border-line-3"
            value={pasted}
            onChange={(e) => setPasted(e.target.value)}
            placeholder="https://…/#/camera?p=…"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            aria-label="Pairing link"
            data-testid="paste-input"
          />
          <div className="mt-3 flex gap-2">
            <Button variant="primary" onClick={() => void submitPaste(pasted)} disabled={!pasted.trim()} data-testid="paste-submit">
              Pair
            </Button>
            <Button onClick={() => void pasteFromClipboard()}>Paste from clipboard</Button>
          </div>
        </Sheet>
      )}
    </div>
  );
}
