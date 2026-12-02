import type { CameraState, CaptureMode } from './controller';

const KEY = 'camlink.camera.mode';

/** The format the user last chose explicitly (on the phone or from the monitor). */
export function loadPreferredMode(): CaptureMode | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CaptureMode>;
    if (typeof parsed.width === 'number' && typeof parsed.height === 'number' && typeof parsed.fps === 'number') {
      return { width: parsed.width, height: parsed.height, fps: parsed.fps };
    }
  } catch {
    /* fall through */
  }
  return null;
}

export function savePreferredMode(mode: CaptureMode): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(mode));
  } catch {
    /* storage unavailable */
  }
}

/**
 * Format used the first time: the largest 16:9 size the camera reports, at
 * 30 fps. On current iPhones that is 3840×2160 at 30 fps; Safari offers no
 * higher rate at 4K or 1080p, so this is both the most detail and, at those
 * sizes, the highest frame rate available. The app then verifies the encoder
 * really sustains it and says so if it does not.
 */
export function defaultStreamMode(cam: Pick<CameraState, 'resolutions' | 'frameRates'>): CaptureMode {
  const widescreen = cam.resolutions.find((r) => Math.abs(r.w / r.h - 16 / 9) < 0.02) ?? cam.resolutions[0];
  const width = widescreen?.w ?? 1920;
  const height = widescreen?.h ?? 1080;
  const atMost30 = cam.frameRates.filter((r) => r <= 30);
  const fps = atMost30.length > 0 ? Math.max(...atMost30) : (cam.frameRates[0] ?? 30);
  return { width, height, fps };
}

export function chooseStreamMode(cam: Pick<CameraState, 'resolutions' | 'frameRates'>): CaptureMode {
  return loadPreferredMode() ?? defaultStreamMode(cam);
}
