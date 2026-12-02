export type OrientationKind = 'portrait' | 'landscape';

export function currentOrientation(): OrientationKind {
  const type = screen.orientation?.type;
  if (type) return type.startsWith('portrait') ? 'portrait' : 'landscape';
  return window.innerHeight >= window.innerWidth ? 'portrait' : 'landscape';
}

export function onOrientationChange(fn: () => void): () => void {
  const target = screen.orientation;
  target?.addEventListener?.('change', fn);
  window.addEventListener('orientationchange', fn);
  window.addEventListener('resize', fn);
  return () => {
    target?.removeEventListener?.('change', fn);
    window.removeEventListener('orientationchange', fn);
    window.removeEventListener('resize', fn);
  };
}

export type LockResult =
  | { ok: true; type: string }
  /** `unsupported`: the browser has no lock API or refuses it for web pages (all iOS / iPadOS browsers). */
  | { ok: false; reason: 'unsupported' | 'denied'; message: string };

type LockableOrientation = ScreenOrientation & {
  lock?: (orientation: string) => Promise<void>;
};

/**
 * Tries to pin the screen to its current orientation.
 *
 * This works in Chromium on Android (fullscreen or installed). Safari on iOS
 * and iPadOS exposes screen.orientation but rejects lock(), and ignores the
 * manifest `orientation` member, so a web app there cannot lock rotation
 * itself. The caller shows the Control Centre instructions in that case.
 */
export async function lockOrientation(): Promise<LockResult> {
  const orientation = screen.orientation as LockableOrientation | undefined;
  if (!orientation || typeof orientation.lock !== 'function') {
    return { ok: false, reason: 'unsupported', message: 'This browser does not let web apps lock screen rotation.' };
  }
  const type = orientation.type;
  try {
    await orientation.lock(type);
    return { ok: true, type };
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    if (name === 'NotSupportedError' || name === 'TypeError') {
      return { ok: false, reason: 'unsupported', message: 'This browser does not let web apps lock screen rotation.' };
    }
    return {
      ok: false,
      reason: 'denied',
      message: 'Rotation lock is only available in fullscreen or when CAMLINK is installed to the Home Screen.',
    };
  }
}

export function unlockOrientation(): void {
  try {
    screen.orientation?.unlock?.();
  } catch {
    /* not locked */
  }
}
