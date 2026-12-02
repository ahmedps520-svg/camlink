import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { acquireWakeLock } from '../lib/platform/wakeLock';

/**
 * Owns an object whose lifetime must match the component's: it is created when
 * the component mounts and destroyed when it unmounts. Returns null until it
 * exists. To rebuild the object, remount the component with a new `key`.
 *
 * The object is created inside the effect rather than during render because it
 * holds real resources (camera, sockets, peer connection) that must be released
 * exactly once per creation, including under React's development double-mount.
 */
export function useResource<T>(create: () => T, destroy: (value: T) => void): T | null {
  const [value, setValue] = useState<T | null>(null);
  const createRef = useLatest(create);
  const destroyRef = useLatest(destroy);
  useEffect(() => {
    const resource = createRef.current();
    const release = destroyRef.current;
    // oxlint-disable-next-line react/set-state-in-effect -- publishing a resource that only exists while this effect is mounted
    setValue(resource);
    return () => {
      release(resource);
      setValue(null);
    };
  }, [createRef, destroyRef]);
  return value;
}

/**
 * Controls that fade away while the picture is being watched. Any call to
 * `poke` (a tap on the picture) shows them again and restarts the timer.
 * `hold` keeps them up while a panel is open.
 */
export function useAutoHide(timeoutMs: number, hold: boolean): { visible: boolean; poke: () => void; hide: () => void } {
  const [visible, setVisible] = useState(true);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const disarm = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  }, []);
  const arm = useCallback(() => {
    disarm();
    timer.current = setTimeout(() => setVisible(false), timeoutMs);
  }, [disarm, timeoutMs]);

  const poke = useCallback(() => {
    setVisible(true);
    arm();
  }, [arm]);
  const hide = useCallback(() => {
    disarm();
    setVisible(false);
  }, [disarm]);

  // Start the countdown on mount and whenever a hold ends; stop it while held.
  useEffect(() => {
    if (hold) disarm();
    else arm();
    return disarm;
  }, [hold, arm, disarm]);

  return { visible: visible || hold, poke, hide };
}

const WAKE_LOCK_SUPPORTED = typeof navigator !== 'undefined' && 'wakeLock' in navigator;

/** Keeps the screen awake while `active`. Reports whether the browser actually granted the lock. */
export function useWakeLock(active: boolean): { supported: boolean; held: boolean } {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!active) return;
    const handle = acquireWakeLock(setHeld);
    return () => {
      handle.release();
      setHeld(false);
    };
  }, [active]);
  return { supported: WAKE_LOCK_SUPPORTED, held: active && held };
}

/** Wall clock that re-renders once a second (countdowns, record timer). */
export function useNow(intervalMs = 1000, enabled = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    const tick = () => setNow(Date.now());
    // Catch up at once when (re-)enabled, then keep time.
    const first = setTimeout(tick, 0);
    const id = setInterval(tick, intervalMs);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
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

/**
 * A ref that always holds the latest value, for callbacks read from long-lived
 * effects and event handlers. Updated in a layout effect, so it is current
 * before any ordinary effect or event handler can read it.
 */
export function useLatest<T>(value: T): React.RefObject<T> {
  const ref = useRef(value);
  useLayoutEffect(() => {
    ref.current = value;
  });
  return ref;
}
