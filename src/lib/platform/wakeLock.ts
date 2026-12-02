import { createLogger } from '../util/log';

const log = createLogger('wake');

export interface WakeLockHandle {
  /** True when the browser confirmed the lock. */
  readonly supported: boolean;
  isActive(): boolean;
  release(): void;
}

/**
 * Keeps the screen on while monitoring or streaming.
 *
 * The lock is dropped by the browser whenever the page is hidden, so it is
 * re-requested each time the page becomes visible again. Where the Screen Wake
 * Lock API is missing (iOS before 16.4) `supported` is false and the UI tells
 * the user to disable Auto-Lock instead of pretending.
 */
export function acquireWakeLock(onChange?: (active: boolean) => void): WakeLockHandle {
  const api = (navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<WakeLockSentinel> } }).wakeLock;
  let sentinel: WakeLockSentinel | null = null;
  let released = false;

  const request = async () => {
    if (!api || released || document.visibilityState !== 'visible' || sentinel) return;
    try {
      const next = await api.request('screen');
      if (released) {
        void next.release();
        return;
      }
      sentinel = next;
      onChange?.(true);
      next.addEventListener('release', () => {
        if (sentinel === next) sentinel = null;
        onChange?.(false);
        // Released by the system (tab hidden, low battery): take it back when possible.
        if (!released) void request();
      });
    } catch (err) {
      log.warn('wake lock refused:', err);
      onChange?.(false);
    }
  };

  const onVisibility = () => {
    if (document.visibilityState === 'visible') void request();
  };
  document.addEventListener('visibilitychange', onVisibility);
  void request();

  return {
    supported: Boolean(api),
    isActive: () => sentinel !== null && !sentinel.released,
    release() {
      released = true;
      document.removeEventListener('visibilitychange', onVisibility);
      const current = sentinel;
      sentinel = null;
      void current?.release().catch(() => undefined);
    },
  };
}
