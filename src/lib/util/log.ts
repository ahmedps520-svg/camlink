export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
  /** Milliseconds since epoch. */
  t: number;
  level: LogLevel;
  scope: string;
  msg: string;
}

const MAX_ENTRIES = 400;
const entries: LogEntry[] = [];
const subs = new Set<() => void>();
let snapshot: readonly LogEntry[] = [];

function push(level: LogLevel, scope: string, parts: unknown[]): void {
  const msg = parts
    .map((p) => {
      if (typeof p === 'string') return p;
      if (p instanceof Error) return `${p.name}: ${p.message}`;
      try {
        return JSON.stringify(p);
      } catch {
        return String(p);
      }
    })
    .join(' ');
  entries.push({ t: Date.now(), level, scope, msg });
  if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES);
  snapshot = entries.slice();
  for (const fn of [...subs]) fn();
  if (import.meta.env?.DEV || level === 'warn' || level === 'error') {
    const fn = level === 'debug' ? console.debug : console[level];
    fn.call(console, `[${scope}]`, ...parts);
  }
}

export interface Logger {
  debug(...parts: unknown[]): void;
  info(...parts: unknown[]): void;
  warn(...parts: unknown[]): void;
  error(...parts: unknown[]): void;
}

/**
 * Scoped logger backed by an in-memory ring buffer. iOS has no developer
 * console without a tethered Mac, so the Diagnostics sheet renders this buffer
 * and can copy it to the clipboard.
 */
export function createLogger(scope: string): Logger {
  return {
    debug: (...p) => push('debug', scope, p),
    info: (...p) => push('info', scope, p),
    warn: (...p) => push('warn', scope, p),
    error: (...p) => push('error', scope, p),
  };
}

export const logStore = {
  subscribe(fn: () => void): () => void {
    subs.add(fn);
    return () => {
      subs.delete(fn);
    };
  },
  get(): readonly LogEntry[] {
    return snapshot;
  },
};

export function formatLog(list: readonly LogEntry[]): string {
  return list
    .map((e) => {
      const d = new Date(e.t);
      const ts = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(
        d.getSeconds(),
      ).padStart(2, '0')}.${String(d.getMilliseconds()).padStart(3, '0')}`;
      return `${ts} ${e.level.toUpperCase().padEnd(5)} ${e.scope}: ${e.msg}`;
    })
    .join('\n');
}
