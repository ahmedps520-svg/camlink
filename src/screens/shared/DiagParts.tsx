import { useState, useSyncExternalStore, type ReactNode } from 'react';
import { batterySupported } from '../../lib/platform/battery';
import { env } from '../../lib/platform/env';
import { fullscreenSupported } from '../../lib/platform/fullscreen';
import { receiveCodecFamilies, sendCodecFamilies, familyLabel } from '../../lib/rtc/codecs';
import type { PathInfo } from '../../lib/rtc/protocol';
import { pathLabel } from '../../lib/rtc/stats';
import type { RelayStatus } from '../../lib/signaling/relayPool';
import { formatLog, logStore } from '../../lib/util/log';
import { Button, StatusDot, cx } from '../../ui/primitives';

export function Row({ label, value, tone }: { label: string; value: ReactNode; tone?: 'ok' | 'warn' | 'bad' }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-line/60 py-[7px] last:border-b-0">
      <span className="label shrink-0">{label}</span>
      <span
        className={cx(
          'readout selectable min-w-0 break-words text-right text-[12px] leading-snug',
          tone === 'ok' && 'text-ok',
          tone === 'warn' && 'text-warn',
          tone === 'bad' && 'text-bad',
          !tone && 'text-fg',
        )}
      >
        {value ?? '—'}
      </span>
    </div>
  );
}

export function ms(value: number | null | undefined, digits = 0): string {
  return value == null || !Number.isFinite(value) ? '—' : `${value.toFixed(digits)} ms`;
}

export function pct(value: number | null | undefined): string {
  return value == null || !Number.isFinite(value) ? '—' : `${value.toFixed(value < 1 ? 2 : 1)} %`;
}

export function RelayList({ relays }: { relays: RelayStatus[] }) {
  if (relays.length === 0) return <p className="text-[12px] text-fg-3">Signaling is not running.</p>;
  return (
    <div>
      {relays.map((relay) => (
        <div key={`${relay.kind}:${relay.label}`} className="flex items-start justify-between gap-3 border-b border-line/60 py-[7px] last:border-b-0">
          <div className="min-w-0">
            <div className="readout truncate text-[12px] text-fg">{relay.label}</div>
            {relay.error && relay.state !== 'open' && <div className="mt-0.5 text-[11px] leading-snug text-fg-3">{relay.error}</div>}
          </div>
          <span className="flex shrink-0 items-center gap-1.5 pt-0.5">
            <StatusDot tone={relay.state === 'open' ? 'ok' : relay.state === 'connecting' ? 'warn' : relay.state === 'idle' ? 'idle' : 'bad'} />
            <span className="label">{relay.state === 'open' ? 'online' : relay.state === 'retrying' ? 'unreachable' : relay.state}</span>
          </span>
        </div>
      ))}
    </div>
  );
}

/** What a web page can truthfully say about the link, and what it cannot. */
export function PathRows({ path, localAddresses }: { path: PathInfo | null; localAddresses?: string[] }) {
  return (
    <>
      <Row label="Path" value={pathLabel(path)} tone={path?.kind === 'relay' ? 'warn' : undefined} />
      <Row label="Candidates" value={path ? `${path.localType ?? '?'} ↔ ${path.remoteType ?? '?'} · ${path.protocol ?? '?'}` : '—'} />
      <Row label="This device" value={path?.localAddress ?? localAddresses?.join(', ') ?? 'hidden by the browser'} />
      <Row label="Other device" value={path?.remoteAddress ?? 'hidden by the browser'} />
    </>
  );
}

export function EnvironmentRows({ wakeLock }: { wakeLock: { supported: boolean; held: boolean } }) {
  const e = env();
  const send = sendCodecFamilies();
  const receive = receiveCodecFamilies();
  return (
    <>
      <Row label="App" value={`CAMLINK ${__APP_VERSION__} (${__BUILD_ID__})`} />
      <Row label="Browser" value={`${e.browser} ${e.browserVersion ?? ''}`.trim()} />
      <Row label="Device" value={`${e.platform}${e.osVersion ? ` ${e.osVersion}` : ''}`} />
      <Row label="Installed" value={e.standalone ? 'Home Screen app' : 'Browser tab'} />
      <Row
        label="Screen wake lock"
        value={wakeLock.supported ? (wakeLock.held ? 'held' : 'not held') : 'not supported — disable Auto-Lock'}
        tone={wakeLock.supported && wakeLock.held ? 'ok' : 'warn'}
      />
      <Row label="Can encode" value={send.length ? send.map(familyLabel).join(', ') : '—'} />
      <Row label="Can decode" value={receive.length ? receive.map(familyLabel).join(', ') : '—'} />
      <Row label="Fullscreen API" value={fullscreenSupported() ? 'available' : 'not available here'} />
      <Row label="Battery API" value={batterySupported() ? 'available' : 'not exposed by this browser'} />
    </>
  );
}

export function LogPanel() {
  const entries = useSyncExternalStore(logStore.subscribe, logStore.get, logStore.get);
  const [copied, setCopied] = useState(false);
  const recent = entries.slice(-120);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(formatLog(entries));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };
  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <span className="text-[11px] text-fg-3">{entries.length} events this session</span>
        <Button size="sm" variant="ghost" onClick={() => void copy()}>
          {copied ? 'Copied' : 'Copy log'}
        </Button>
      </div>
      <pre className="selectable scroll-y max-h-56 overflow-x-auto rounded-[6px] border border-line bg-ink-1 p-2 font-mono text-[10px] leading-[1.5] text-fg-2">
        {recent.length ? formatLog(recent) : 'Nothing logged yet.'}
      </pre>
    </div>
  );
}
