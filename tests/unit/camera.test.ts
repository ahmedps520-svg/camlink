import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CameraController } from '../../src/lib/camera/controller';
import { modePriority } from '../../src/lib/camera/localCommands';
import { chooseStreamMode, defaultStreamMode, loadPreferredMode, savePreferredMode } from '../../src/lib/camera/preferences';

/**
 * The camera controller against a stand-in for an iPhone camera in Safari.
 *
 * The stand-in follows what WebKit's capture code does (see docs/RESEARCH.md):
 * one format per frame size, 30 fps at 720p / 1080p / 4K and 60 fps only at
 * 1440×1080 and below; any size up to the maximum is delivered by scaling or
 * cropping a larger format; an `ideal` frame rate the chosen size cannot do is
 * dropped. It is a model of documented behaviour, not a recording of a device.
 */
interface Format {
  w: number;
  h: number;
  maxFps: number;
}

const IPHONE_FORMATS: Format[] = [
  { w: 4032, h: 3024, maxFps: 30 },
  { w: 3840, h: 2160, maxFps: 30 },
  { w: 1920, h: 1440, maxFps: 30 },
  { w: 1920, h: 1080, maxFps: 30 },
  { w: 1440, h: 1080, maxFps: 60 },
  { w: 1280, h: 720, maxFps: 30 },
  { w: 1024, h: 768, maxFps: 60 },
  { w: 640, h: 480, maxFps: 60 },
];

type Constraints = MediaTrackConstraints & { advanced?: Array<Record<string, unknown>> };

class FakeTrack extends EventTarget {
  label = 'Back Triple Camera';
  muted = false;
  readyState: 'live' | 'ended' = 'live';
  contentHint = '';
  /** Simulates holding the phone upright: iOS swaps the delivered width and height. */
  portrait = false;
  readonly applied: Constraints[] = [];
  private width = 640;
  private height = 480;
  private frameRate = 30;
  private zoom = 1;
  private torch = false;
  private whiteBalanceMode = 'continuous';

  getSettings() {
    return {
      width: this.portrait ? this.height : this.width,
      height: this.portrait ? this.width : this.height,
      frameRate: this.frameRate,
      deviceId: 'back-triple',
      facingMode: 'environment',
      zoom: this.zoom,
      torch: this.torch,
      whiteBalanceMode: this.whiteBalanceMode,
    };
  }

  getCapabilities() {
    return {
      width: { min: 1, max: 4032 },
      height: { min: 1, max: 3024 },
      frameRate: { min: 1, max: 60 },
      facingMode: ['environment'],
      zoom: { min: 0.5, max: 10 },
      torch: true,
      whiteBalanceMode: ['manual', 'continuous'],
      // Reported by Safari, but there is no focusMode to switch to manual, so it cannot be set.
      focusDistance: { min: 0.12, max: 1 },
    };
  }

  async applyConstraints(constraints: Constraints) {
    this.applied.push(constraints);
    const ideal = (value: unknown): number | null =>
      value && typeof value === 'object' && 'ideal' in value ? (value as { ideal: number }).ideal : null;
    const w = ideal(constraints.width) ?? 640;
    const h = ideal(constraints.height) ?? 480;
    const fps = ideal(constraints.frameRate);
    const area = (f: Format) => f.w * f.h;
    const sameAspect = (f: Format) => Math.abs(f.w / f.h - w / h) < 0.01;
    const bigEnough = IPHONE_FORMATS.filter((f) => f.w >= w && f.h >= h).sort((a, b) => area(a) - area(b));
    const source =
      IPHONE_FORMATS.find((f) => f.w === w && f.h === h) ?? bigEnough.find(sameAspect) ?? bigEnough[0] ?? IPHONE_FORMATS[0]!;
    this.width = Math.min(w, source.w);
    this.height = Math.min(h, source.h);
    this.frameRate = fps == null ? Math.min(30, source.maxFps) : Math.min(fps, source.maxFps);
    for (const set of constraints.advanced ?? []) {
      if (typeof set.zoom === 'number') this.zoom = set.zoom;
      if (typeof set.torch === 'boolean') this.torch = set.torch;
      if (typeof set.whiteBalanceMode === 'string') this.whiteBalanceMode = set.whiteBalanceMode;
    }
  }

  stop() {
    this.readyState = 'ended';
  }
}

let track: FakeTrack;
const storage = new Map<string, string>();

beforeEach(() => {
  track = new FakeTrack();
  storage.clear();
  const noop = () => undefined;
  vi.stubGlobal('window', { isSecureContext: true, addEventListener: noop, removeEventListener: noop });
  vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: noop, removeEventListener: noop });
  vi.stubGlobal('screen', {});
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
  });
  vi.stubGlobal('navigator', {
    mediaDevices: {
      addEventListener: noop,
      removeEventListener: noop,
      getUserMedia: async (constraints: { video: Constraints }) => {
        await track.applyConstraints(constraints.video);
        return { getVideoTracks: () => [track], getTracks: () => [track] };
      },
      enumerateDevices: async () => [
        { kind: 'videoinput', deviceId: 'front', label: 'Front Camera' },
        { kind: 'videoinput', deviceId: 'back-triple', label: 'Back Triple Camera' },
        { kind: 'videoinput', deviceId: 'back-uw', label: 'Back Ultra Wide Camera' },
        { kind: 'audioinput', deviceId: 'mic', label: 'iPhone Microphone' },
      ],
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function startedController(): Promise<CameraController> {
  const controller = new CameraController();
  expect(await controller.start({ facing: 'environment' })).toBe(true);
  return controller;
}

describe('camera controller on an iPhone-like camera', () => {
  it('opens the camera and reports what it can really do', async () => {
    const controller = await startedController();
    const state = controller.store.get();
    expect(state.status).toBe('live');
    expect(state.facing).toBe('environment');
    expect(state.actual).toEqual({ width: 1280, height: 720, fps: 30 });
    expect(state.limits).toEqual({ maxLong: 4032, maxShort: 3024, minFps: 1, maxFps: 60 });
    // The sensor's own 12 MP format is offered ahead of the standard video sizes.
    expect(state.resolutions.map((r) => r.label)).toEqual(['12 MP 4:3', '4K', '1440p', '1080p', '1080p 4:3', '720p', '480p']);
    expect(state.frameRates).toEqual([24, 25, 30, 50, 60]);
    expect(state.devices.map((d) => d.label)).toEqual(['Front Camera', 'Back Triple Camera', 'Back Ultra Wide Camera']);
    controller.dispose();
  });

  it('offers only the controls Safari can set, and names the ones it cannot', async () => {
    const controller = await startedController();
    const { controls, unavailableControls } = controller.store.get();
    expect(controls.map((c) => `${c.key}:${c.kind}`)).toEqual(['zoom:range', 'torch:toggle', 'whiteBalanceMode:select']);
    expect(controls.find((c) => c.key === 'zoom')).toMatchObject({ min: 0.5, max: 10, value: 1 });
    // focusDistance is advertised by Safari but is not settable, so no dead slider is shown for it.
    expect(controls.some((c) => c.key === 'focusDistance')).toBe(false);
    expect(unavailableControls).toEqual(['Focus mode', 'Exposure mode', 'Exposure comp.']);
    controller.dispose();
  });

  it('delivers 4K at 30 fps without comment', async () => {
    const controller = await startedController();
    await controller.setMode({ width: 3840, height: 2160, fps: 30 }, 'resolution');
    expect(controller.store.get().actual).toEqual({ width: 3840, height: 2160, fps: 30 });
    expect(controller.store.get().modeNotice).toBeNull();
    controller.dispose();
  });

  it('keeps the size and says so when the chosen size cannot do the frame rate', async () => {
    const controller = await startedController();
    await controller.setMode({ width: 3840, height: 2160, fps: 60 }, 'resolution');
    expect(controller.store.get().actual).toEqual({ width: 3840, height: 2160, fps: 30 });
    expect(controller.store.get().requested).toEqual({ width: 3840, height: 2160, fps: 60 });
    expect(controller.store.get().modeNotice).toBe(
      '60 fps is not available at 3840×2160 on this camera. Capturing 3840×2160 at 30 fps.',
    );
    controller.dispose();
  });

  it('steps the size down to reach 60 fps when the frame rate is what was chosen', async () => {
    const controller = await startedController();
    await controller.setMode({ width: 1920, height: 1080, fps: 30 }, 'resolution');
    await controller.setMode({ width: 1920, height: 1080, fps: 60 }, 'fps');
    // 1440×1080 is the largest size Safari offers at 60 fps.
    expect(controller.store.get().actual).toEqual({ width: 1440, height: 1080, fps: 60 });
    expect(controller.store.get().modeNotice).toBe(
      '1920×1080 is not available at 60 fps on this camera. Capturing 1440×1080 at 60 fps.',
    );

    // From 4K the same choice lands on the same format.
    await controller.setMode({ width: 3840, height: 2160, fps: 60 }, 'fps');
    expect(controller.store.get().actual).toEqual({ width: 1440, height: 1080, fps: 60 });
    // Going back to 30 fps restores the size that was asked for.
    await controller.setMode({ width: 3840, height: 2160, fps: 30 }, 'fps');
    expect(controller.store.get().actual).toEqual({ width: 3840, height: 2160, fps: 30 });
    expect(controller.store.get().modeNotice).toBeNull();
    controller.dispose();
  });

  it('treats the rotated frame of an upright phone as the same format', async () => {
    const controller = await startedController();
    track.portrait = true;
    await controller.setMode({ width: 1920, height: 1080, fps: 30 }, 'resolution');
    expect(controller.store.get().actual).toEqual({ width: 1080, height: 1920, fps: 30 });
    expect(controller.store.get().modeNotice).toBeNull();
    // Constraints are always sent in landscape terms; asking for 1080×1920 would make Safari crop.
    expect(track.applied.at(-1)).toMatchObject({ width: { ideal: 1920 }, height: { ideal: 1080 } });
    controller.dispose();
  });

  it('sends the format along with every control change, so zoom never resets the resolution', async () => {
    const controller = await startedController();
    await controller.setMode({ width: 3840, height: 2160, fps: 30 }, 'resolution');
    controller.setControl('zoom', 2);
    controller.setControl('zoom', 2.5); // rapid changes coalesce
    controller.setControl('torch', true);
    await controller.setMode({ width: 3840, height: 2160, fps: 30 }, 'resolution'); // waits for the queue to drain

    const withControls = track.applied.filter((c) => c.advanced);
    expect(withControls.length).toBeGreaterThan(0);
    for (const constraints of withControls) {
      expect(constraints).toMatchObject({ width: { ideal: 3840 }, height: { ideal: 2160 } });
    }
    expect(withControls.at(-1)!.advanced).toEqual([{ zoom: 2.5, torch: true }]);
    expect(controller.store.get().actual).toEqual({ width: 3840, height: 2160, fps: 30 });
    expect(controller.store.get().controls.find((c) => c.key === 'zoom')!.value).toBe(2.5);
    expect(controller.store.get().controls.find((c) => c.key === 'torch')!.value).toBe(true);
    controller.dispose();
  });

  it('releases the camera on stop', async () => {
    const controller = await startedController();
    controller.stop();
    expect(track.readyState).toBe('ended');
    expect(controller.store.get().status).toBe('idle');
    expect(controller.store.get().stream).toBeNull();
    controller.dispose();
  });

  it('explains a refused permission and an insecure page', async () => {
    const mediaDevices = (navigator as unknown as { mediaDevices: { getUserMedia: unknown } }).mediaDevices;
    mediaDevices.getUserMedia = async () => {
      throw Object.assign(new Error('denied'), { name: 'NotAllowedError' });
    };
    const refused = new CameraController();
    expect(await refused.start()).toBe(false);
    expect(refused.store.get().error).toMatchObject({ code: 'denied', title: 'Camera access is blocked' });
    refused.dispose();

    (window as unknown as { isSecureContext: boolean }).isSecureContext = false;
    const insecure = new CameraController();
    expect(await insecure.start()).toBe(false);
    expect(insecure.store.get().error?.code).toBe('insecure');
    insecure.dispose();
  });
});

describe('stream format preferences', () => {
  it('starts with the largest 16:9 size at 30 fps', async () => {
    const controller = await startedController();
    expect(defaultStreamMode(controller.store.get())).toEqual({ width: 3840, height: 2160, fps: 30 });
    expect(chooseStreamMode(controller.store.get())).toEqual({ mode: { width: 3840, height: 2160, fps: 30 }, priority: 'resolution' });
    controller.dispose();
  });

  it('falls back sensibly on cameras that report little', () => {
    expect(defaultStreamMode({ resolutions: [{ w: 1280, h: 720, label: '720p' }], frameRates: [60] })).toEqual({ width: 1280, height: 720, fps: 60 });
    expect(defaultStreamMode({ resolutions: [], frameRates: [] })).toEqual({ width: 1920, height: 1080, fps: 30 });
  });

  it('remembers what was chosen and which half of it mattered', () => {
    expect(loadPreferredMode()).toBeNull();
    savePreferredMode({ width: 1920, height: 1080, fps: 60 }, 'fps');
    expect(loadPreferredMode()).toEqual({ mode: { width: 1920, height: 1080, fps: 60 }, priority: 'fps' });
    expect(chooseStreamMode({ resolutions: [], frameRates: [] }).priority).toBe('fps');
    storage.set('camlink.camera.mode', 'not json');
    expect(loadPreferredMode()).toBeNull();
  });

  it('knows whether the size or the frame rate was just picked', () => {
    const current = { width: 1920, height: 1080, fps: 30 };
    expect(modePriority(current, { width: 1920, height: 1080, fps: 60 })).toBe('fps');
    expect(modePriority(current, { width: 3840, height: 2160, fps: 30 })).toBe('resolution');
    expect(modePriority(current, { width: 3840, height: 2160, fps: 60 })).toBe('resolution');
  });
});
