import { useCallback, useEffect, useRef, useState } from 'react';
import { acquireWakeLock } from '../lib/platform/wakeLock';

/**
 * Controls that fade away while the picture is being watched. Any call to
 * `poke` (touch, pointer move, key) shows them again and restarts the timer.
 * `hold` keeps them up while a panel is open.
 */
export function useAutoHide(timeoutMs: number, hold: boolean): { visible: boolean; poke: () => void; hide: () => void } {
  const [visible, setVisible] = useState(true);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const arm = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setVisible(false), timeoutMs);
  }, [timeoutMs]);

  const poke = useCallback(() => {
    setVisible(true);
    arm();
  }, [arm]);

  const hide = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    setVisible(false);
  }, []);

  useEffect(() => {
    if (hold) {
      if (timer.current) clearTimeout(timer.current);
      setVisible(true);
    } else {
      arm();
    }
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [hold, arm]);

  return { visible: visible || hold, poke, hide };
}

/** Keeps the screen awake while `active`. Reports whether the browser actually granted the lock. */
export function useWakeLock(active: boolean): { supported: boolean; held: boolean } {
  const [held, setHeld] = useState(false);
  const [supported, setSupported] = useState(true);
  useEffect(() => {
    if (!active) return;
    const handle = acquireWakeLock(setHeld);
    setSupported(handle.supported);
    return () => {
      handle.release();
      setHeld(false);
    };
  }, [active]);
  return { supported, held };
}

/** Wall clock that re-renders once a second (countdowns, record timer). */
export function useNow(intervalMs = 1000, enabled = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs, enabled]);
  return now;
}

export function useElementSize<T extends HTMLElement>(): [React.RefObject<T | null>, { width: number; height: number }] {
  const ref = useRef<T | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      setSize((prev) => (prev.width === rect.width && prev.height === rect.height ? prev : { width: rect.width, height: rect.height }));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, size];
}

/** State mirrored to localStorage, for tool preferences that should survive a reload. */
export function usePersistentState<T>(key: string, initial: T): [T, (value: T | ((prev: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      if (raw != null) return { ...(initial as object), ...(JSON.parse(raw) as object) } as T;
    } catch {
      /* fall through */
    }
    return initial;
  });
  const set = useCallback(
    (next: T | ((prev: T) => T)) => {
      setValue((prev) => {
        const resolved = typeof next === 'function' ? (next as (p: T) => T)(prev) : next;
        try {
          localStorage.setItem(key, JSON.stringify(resolved));
        } catch {
          /* storage unavailable */
        }
        return resolved;
      });
    },
    [key],
  );
  return [value, set];
}

export function useLatest<T>(value: T): React.RefObject<T> {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}
