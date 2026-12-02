import { useEffect, useState } from 'react';
import { useNow } from '../../app/hooks';
import type { MonitorState } from '../../lib/rtc/monitorSession';
import { PAIRING_TTL_SECONDS } from '../../lib/rtc/protocol';
import { formatDuration } from '../../lib/util/misc';
import { Icon } from '../../ui/icons';
import { Button, Notice, Spinner, StatusDot } from '../../ui/primitives';
import { QrCode } from '../../ui/QrCode';

interface Props {
  state: MonitorState;
  /** Whether the browser granted the screen wake lock. */
  awake: boolean;
  onNewCode: () => void;
  onGuide: () => void;
  onSettings: () => void;
  onDiagnostics: () => void;
  onWiredInput: () => void;
  onExit: () => void;
}

function computeQrSize(): number {
  const w = window.innerWidth;
  const h = window.innerHeight;
  const landscape = w > h && w >= 720;
  const budget = landscape ? Math.min(h - 220, w * 0.38) : Math.min(w - 64, h * 0.42);
  return Math.round(Math.max(200, Math.min(380, budget)));
}

function useQrSize(): number {
  const [size, setSize] = useState(computeQrSize);
  useEffect(() => {
    const onResize = () => setSize(computeQrSize());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return size;
}

export function PairingPanel({ state, awake, onNewCode, onGuide, onSettings, onDiagnostics, onWiredInput, onExit }: Props) {
  const now = useNow(1000);
  const qrSize = useQrSize();
  const [copied, setCopied] = useState(false);
  const [relaysDownLong, setRelaysDownLong] = useState(false);

  const pairing = state.pairing;
  const remaining = pairing ? Math.max(0, (pairing.expiresAt - now) / 1000) : 0;
  const total = PAIRING_TTL_SECONDS;
  const relayCount = state.relays.length;
  const relaysDown = relayCount > 0 && state.relaysOpen === 0;

  // Relays take a moment to connect; only call it a problem once it has lasted.
  useEffect(() => {
    if (!relaysDown) return;
    const id = setTimeout(() => setRelaysDownLong(true), 5000);
    return () => clearTimeout(id);
  }, [relaysDown]);
  const showOffline = relaysDown && relaysDownLong;

  const copy = async () => {
    if (!pairing) return;
    try {
      await navigator.clipboard.writeText(pairing.url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  const waitingForPeer = state.resuming || state.phase === 'connecting' || (state.phase === 'reconnecting' && !pairing);

  return (
    <div className="absolute inset-0 flex flex-col bg-ink-0" data-testid="pairing-panel">
      <header className="pt-safe px-safe flex shrink-0 items-center justify-between border-b border-line">
        <div className="flex h-12 items-center gap-3 pl-4">
          <button type="button" aria-label="Back" onClick={onExit} className="-ml-2 flex h-10 w-10 items-center justify-center rounded-md text-fg-2 active:bg-fg/10">
            <Icon.ChevronLeft size={18} />
          </button>
          <span className="label !text-[10px] !text-fg">Camlink</span>
          <span className="label">Monitor</span>
        </div>
        <div className="flex items-center gap-1 pr-2">
          <Button size="sm" variant="ghost" onClick={onGuide}>
            Guide
          </Button>
          <Button size="sm" variant="ghost" onClick={onSettings}>
            Settings
          </Button>
          <Button size="sm" variant="ghost" onClick={onDiagnostics}>
            Diagnostics
          </Button>
        </div>
      </header>

      <div className="scroll-y px-safe min-h-0 flex-1">
        <div className="mx-auto flex min-h-full w-full max-w-[920px] flex-col items-center justify-center gap-8 px-6 py-8 md:flex-row md:items-center md:gap-14">
          {waitingForPeer ? (
            <div className="flex w-full max-w-sm flex-col items-start gap-4" data-testid="waiting-peer">
              <Spinner />
              <h1 className="text-[22px] font-medium leading-tight tracking-[-0.01em]">
                {state.phase === 'connecting' ? 'Camera found' : 'Reconnecting'}
              </h1>
              <p className="text-[14px] leading-relaxed text-fg-2">
                {state.phase === 'connecting'
                  ? `Setting up the video link with ${state.camera?.label ?? 'the camera'}.`
                  : `Waiting for ${state.camera?.label ?? 'the camera'} to come back. Keep CAMLINK open and in front on the iPhone.`}
              </p>
              {state.problem && (
                <Notice tone="warn" title={state.problem.title}>
                  {state.problem.detail}
                </Notice>
              )}
              <Button onClick={onNewCode}>Pair a different camera</Button>
            </div>
          ) : (
            <>
              <div className="flex shrink-0 flex-col items-center">
                <div className="rounded-[10px] bg-white p-1" style={{ width: qrSize + 8, height: qrSize + 8 }}>
                  {pairing ? (
                    <QrCode value={pairing.url} size={qrSize} />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center bg-white">
                      <span className="label !text-ink-5">Preparing…</span>
                    </div>
                  )}
                </div>
                <div className="mt-3 h-[2px] overflow-hidden rounded-full bg-ink-4" style={{ width: qrSize + 8 }}>
                  <div className="h-full bg-fg-2 transition-[width] duration-1000 ease-linear" style={{ width: `${(remaining / total) * 100}%` }} />
                </div>
                <div className="mt-2 flex items-center gap-2">
                  <span className="label">Code refreshes in</span>
                  <span className="readout text-[12px] text-fg" data-testid="pairing-countdown">
                    {formatDuration(remaining)}
                  </span>
                </div>
              </div>

              <div className="flex w-full max-w-sm flex-col gap-5">
                <div>
                  <h1 className="text-[24px] font-medium leading-tight tracking-[-0.01em]">Scan to connect a camera</h1>
                  <ol className="mt-4 space-y-2.5 text-[14px] leading-relaxed text-fg-2">
                    <li className="flex gap-3">
                      <span className="readout mt-[2px] text-[11px] text-fg-3">01</span>
                      <span>
                        Open CAMLINK on the iPhone and choose <span className="text-fg">Camera</span>.
                      </span>
                    </li>
                    <li className="flex gap-3">
                      <span className="readout mt-[2px] text-[11px] text-fg-3">02</span>
                      <span>Allow camera access and point it at this code.</span>
                    </li>
                    <li className="flex gap-3">
                      <span className="readout mt-[2px] text-[11px] text-fg-3">03</span>
                      <span>The live picture appears here on its own.</span>
                    </li>
                  </ol>
                  <p className="mt-3 text-[12px] leading-relaxed text-fg-3">
                    The iPhone’s own Camera app can scan it too; that opens CAMLINK in Safari.
                  </p>
                </div>

                <div className="rounded-[8px] border border-line bg-ink-2">
                  <div className="flex items-center justify-between border-b border-line px-3 py-2">
                    <span className="label">Signaling</span>
                    <span className="flex items-center gap-2" data-testid="relay-status">
                      <StatusDot tone={state.relaysOpen > 0 ? 'ok' : relayCount === 0 ? 'idle' : 'warn'} blink={state.relaysOpen === 0 && relayCount > 0} />
                      <span className="readout text-[12px] text-fg">
                        {state.relaysOpen}/{relayCount} relays online
                      </span>
                    </span>
                  </div>
                  <div className="flex items-center justify-between border-b border-line px-3 py-2">
                    <span className="label">Direct link</span>
                    <span className="readout text-[12px] text-fg">
                      {state.ice?.relayOnly ? 'TURN relay only' : state.ice?.hasTurn ? 'STUN + TURN fallback' : 'STUN, no relay fallback'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between border-b border-line px-3 py-2">
                    <span className="label">Security</span>
                    <span className="readout text-[12px] text-fg">One-time code · end-to-end encrypted</span>
                  </div>
                  <div className="flex items-center justify-between px-3 py-2">
                    <span className="label">Screen</span>
                    <span className={`readout text-[12px] ${awake ? 'text-fg' : 'text-warn'}`}>
                      {awake ? 'Kept awake' : 'May auto-lock · set Auto-Lock to Never'}
                    </span>
                  </div>
                </div>

                {showOffline && (
                  <Notice tone="warn" title="No signaling relay is reachable">
                    Pairing needs internet access on both devices. Check this device’s connection, or open Settings to
                    use a relay you host.
                  </Notice>
                )}
                {state.problem && !showOffline && (
                  <Notice tone="warn" title={state.problem.title}>
                    {state.problem.detail}
                  </Notice>
                )}

                <div className="flex flex-wrap gap-2">
                  <Button onClick={onNewCode} data-testid="new-code">
                    <Icon.Refresh size={16} /> New code
                  </Button>
                  <Button onClick={() => void copy()} data-testid="copy-link">
                    <Icon.Copy size={16} /> {copied ? 'Copied' : 'Copy link'}
                  </Button>
                  <Button variant="ghost" onClick={onWiredInput} data-testid="wired-input">
                    <Icon.Cable size={16} /> Wired input
                  </Button>
                </div>
                {/* The same link the QR code carries, for pairing without a camera (and for automated tests). */}
                <input
                  readOnly
                  aria-label="Pairing link"
                  data-testid="pairing-url"
                  value={pairing?.url ?? ''}
                  onFocus={(e) => e.currentTarget.select()}
                  className="selectable w-full truncate rounded-[6px] border border-line bg-ink-1 px-2.5 py-1.5 font-mono text-[10px] text-fg-3 outline-none"
                />
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
