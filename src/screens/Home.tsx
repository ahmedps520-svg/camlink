import { useState, type ReactNode } from 'react';
import { installUpdate, useInstallPrompt, usePwaState } from '../app/pwa';
import { navigate } from '../app/router';
import { checkCompatibility, env } from '../lib/platform/env';
import { Icon } from '../ui/icons';
import { Button, Notice, Sheet, cx } from '../ui/primitives';
import { ConnectionGuide } from './shared/ConnectionGuide';

function RoleTile({
  icon,
  title,
  subtitle,
  suggested,
  onClick,
  testId,
}: {
  icon: ReactNode;
  title: string;
  subtitle: string;
  suggested: boolean;
  onClick: () => void;
  testId: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      data-testid={testId}
      className={cx(
        'group flex min-h-[132px] flex-1 flex-col justify-between rounded-[12px] border bg-ink-2 p-5 text-left transition-colors duration-150 active:bg-ink-3',
        suggested ? 'border-line-3' : 'border-line',
      )}
    >
      <div className="flex items-start justify-between">
        <span className="flex h-10 w-10 items-center justify-center rounded-[8px] border border-line-2 text-fg">{icon}</span>
        {suggested && <span className="label !text-fg-2">Suggested for this device</span>}
      </div>
      <div className="mt-5 flex items-end justify-between gap-3">
        <div>
          <div className="text-[19px] font-medium leading-tight tracking-[-0.01em]">{title}</div>
          <div className="mt-1 text-[13px] leading-snug text-fg-3">{subtitle}</div>
        </div>
        <Icon.ChevronRight size={18} className="shrink-0 text-fg-3" />
      </div>
    </button>
  );
}

function InstallSheet({ onClose }: { onClose: () => void }) {
  const e = env();
  const install = useInstallPrompt();
  return (
    <Sheet title="Install CAMLINK" onClose={onClose} testId="install-sheet">
      <p className="text-[13px] leading-relaxed text-fg-2">
        Installed to the Home Screen, CAMLINK opens full screen without browser bars and starts even with no
        connection.
      </p>
      {e.isApple ? (
        <>
          <ol className="mt-4 space-y-3 text-[13px] leading-relaxed text-fg-2">
            <li className="flex gap-3">
              <span className="readout mt-[2px] text-[11px] text-fg-3">01</span>
              <span>
                Open this page in <span className="text-fg">Safari</span>.
              </span>
            </li>
            <li className="flex items-start gap-3">
              <span className="readout mt-[2px] text-[11px] text-fg-3">02</span>
              <span className="flex flex-wrap items-center gap-1.5">
                Tap <span className="text-fg">Share</span> <Icon.Share size={16} className="text-fg" />
                {e.platform === 'ipados' ? 'in the toolbar at the top.' : 'in the toolbar.'}
              </span>
            </li>
            <li className="flex items-start gap-3">
              <span className="readout mt-[2px] text-[11px] text-fg-3">03</span>
              <span className="flex flex-wrap items-center gap-1.5">
                Choose <span className="text-fg">Add to Home Screen</span> <Icon.Plus size={16} className="text-fg" /> and tap Add.
              </span>
            </li>
          </ol>
          <div className="mt-4">
            <Notice tone="info" title="Good to know on iPhone">
              iOS asks for camera permission again each time a Home Screen app is opened, and Home Screen apps
              occasionally fail to start the camera. If that happens, close the app completely and reopen it, or use
              CAMLINK in Safari for the camera. The monitor is unaffected.
            </Notice>
          </div>
        </>
      ) : install.available ? (
        <div className="mt-4">
          <Button variant="primary" onClick={() => void install.prompt()}>
            Install
          </Button>
        </div>
      ) : (
        <p className="mt-4 text-[13px] leading-relaxed text-fg-2">
          In Chrome or Edge open the browser menu and choose <span className="text-fg">Install app</span> or{' '}
          <span className="text-fg">Add to Home screen</span>.
        </p>
      )}
    </Sheet>
  );
}

export function Home() {
  const e = env();
  const pwa = usePwaState();
  const [sheet, setSheet] = useState<'guide' | 'install' | null>(null);
  const issues = checkCompatibility('monitor').filter((i) => i.severity === 'blocker');
  const suggestCamera = e.isPhone;
  const suggestMonitor = e.isTablet || e.platform === 'desktop';

  return (
    <div className="absolute inset-0 flex flex-col bg-ink-0" data-testid="home">
      <div className="scroll-y pt-safe px-safe pb-safe min-h-0 flex-1">
        <div className="mx-auto flex min-h-full w-full max-w-[760px] flex-col justify-center px-6 py-10">
          <div className="flex items-center gap-3">
            <span className="relative flex h-9 w-9 items-center justify-center rounded-[9px] border border-line-2">
              <span className="h-4 w-4 rounded-full border border-fg" />
              <span className="absolute right-[7px] top-[7px] h-[5px] w-[5px] rounded-full bg-rec" />
            </span>
            <span className="readout text-[13px] tracking-[0.32em] text-fg">CAMLINK</span>
          </div>
          <h1 className="mt-7 max-w-[18ch] text-[34px] font-medium leading-[1.08] tracking-[-0.02em] sm:text-[40px]">
            A wireless monitor for your iPhone camera.
          </h1>
          <p className="mt-4 max-w-[52ch] text-[15px] leading-relaxed text-fg-2">
            One device shows a code, the other scans it, and the live picture appears. Direct device-to-device video,
            end-to-end encrypted, no account.
          </p>

          {issues.length > 0 && (
            <div className="mt-6 space-y-2">
              {issues.map((issue) => (
                <Notice key={issue.id} tone="bad" title={issue.title}>
                  {issue.detail}
                </Notice>
              ))}
            </div>
          )}

          <div className="mt-8 flex flex-col gap-3 sm:flex-row">
            <RoleTile
              icon={<Icon.Monitor size={22} />}
              title="Monitor"
              subtitle="Show the code and watch the picture. For the iPad."
              suggested={suggestMonitor}
              onClick={() => navigate('/monitor')}
              testId="role-monitor"
            />
            <RoleTile
              icon={<Icon.Camera size={22} />}
              title="Camera"
              subtitle="Scan the code and send the picture. For the iPhone."
              suggested={suggestCamera}
              onClick={() => navigate('/camera')}
              testId="role-camera"
            />
          </div>

          {pwa.updateReady && (
            <div className="mt-5">
              <Notice
                tone="info"
                title="A newer version of CAMLINK is ready"
                action={
                  <Button size="sm" variant="primary" onClick={installUpdate}>
                    Update now
                  </Button>
                }
              >
                Updating reloads the app. Both devices should run the same version.
              </Notice>
            </div>
          )}

          <div className="mt-8 flex flex-wrap items-center gap-2">
            <Button variant="ghost" size="sm" onClick={() => setSheet('guide')} data-testid="home-guide">
              <Icon.Cable size={16} /> Wi-Fi, wired and USB explained
            </Button>
            {!e.standalone && (
              <Button variant="ghost" size="sm" onClick={() => setSheet('install')} data-testid="home-install">
                <Icon.Plus size={16} /> Install to Home Screen
              </Button>
            )}
          </div>

          <div className="mt-10 flex items-center gap-3 border-t border-line pt-4">
            <span className="label">v{__APP_VERSION__}</span>
            <span className="label">{e.standalone ? 'Installed' : 'Browser'}</span>
            {pwa.offlineReady && <span className="label">Available offline</span>}
          </div>
        </div>
      </div>
      {sheet === 'guide' && <ConnectionGuide onClose={() => setSheet(null)} />}
      {sheet === 'install' && <InstallSheet onClose={() => setSheet(null)} />}
    </div>
  );
}
