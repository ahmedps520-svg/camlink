import type { RemoteControlDescriptor } from '../rtc/protocol';
import { Emitter } from '../util/emitter';
import { createLogger } from '../util/log';
import { errorMessage, errorName, SerialQueue, sleep } from '../util/misc';
import { Store } from '../util/store';

const log = createLogger('camera');

export type Facing = 'user' | 'environment' | 'unknown';

/** Always expressed in landscape terms (width >= height); the sensor is landscape whatever way the phone is held. */
export interface CaptureMode {
  width: number;
  height: number;
  fps: number;
}

export interface ResolutionOption {
  w: number;
  h: number;
  label: string;
}

export interface CameraDevice {
  id: string;
  label: string;
  facing: Facing;
}

export type CameraErrorCode = 'denied' | 'not-found' | 'in-use' | 'insecure' | 'unsupported' | 'unknown';

export interface CameraError {
  code: CameraErrorCode;
  title: string;
  detail: string;
}

export interface ActualCapture {
  /** As delivered by the track, i.e. after the OS rotated the frame for the current orientation. */
  width: number;
  height: number;
  fps: number | null;
}

export interface CaptureLimits {
  maxLong: number;
  maxShort: number;
  minFps: number;
  maxFps: number;
}

export interface CameraState {
  status: 'idle' | 'starting' | 'live' | 'error';
  error: CameraError | null;
  stream: MediaStream | null;
  devices: CameraDevice[];
  deviceId: string | null;
  deviceLabel: string | null;
  facing: Facing;
  requested: CaptureMode;
  actual: ActualCapture | null;
  /** Maximums the camera itself reports, or null when the browser cannot say. */
  limits: CaptureLimits | null;
  resolutions: ResolutionOption[];
  frameRates: number[];
  controls: RemoteControlDescriptor[];
  /** Pro controls this browser does not expose for this camera. Shown so their absence is explained. */
  unavailableControls: string[];
  /** Explanation when the camera could not deliver exactly what was requested. */
  modeNotice: string | null;
  /** The OS has paused capture (app in background, phone call, another app took the camera). */
  interrupted: boolean;
  busy: boolean;
}

interface CameraEvents {
  /** The live track changed (new camera, or capture restarted). `null` when capture stopped. */
  track: MediaStreamTrack | null;
}

/**
 * Ordered by pixel count. 1440×1080 is listed because on Apple cameras it is the
 * largest format Safari offers at 60 fps: WebKit keeps one sensor format per
 * frame size, and the ones it keeps for 720p, 1080p and 4K top out at 30 fps.
 */
export const STANDARD_RESOLUTIONS: ResolutionOption[] = [
  { w: 3840, h: 2160, label: '4K' },
  { w: 2560, h: 1440, label: '1440p' },
  { w: 1920, h: 1080, label: '1080p' },
  { w: 1440, h: 1080, label: '1080p 4:3' },
  { w: 1280, h: 720, label: '720p' },
  { w: 640, h: 480, label: '480p' },
];

const STANDARD_FRAME_RATES = [24, 25, 30, 50, 60, 120, 240];

/** Fast to start and quick to decode: used while scanning the pairing code. */
export const SCAN_MODE: CaptureMode = { width: 1280, height: 720, fps: 30 };

interface ControlSpec {
  key: string;
  label: string;
  /** Setting this control only makes sense once another control is in manual mode. */
  manualOf?: string;
  /** Listed under "not available" when the browser does not expose it. */
  advertise?: boolean;
}

const CONTROL_SPECS: ControlSpec[] = [
  { key: 'zoom', label: 'Zoom', advertise: true },
  { key: 'torch', label: 'Torch', advertise: true },
  { key: 'focusMode', label: 'Focus mode', advertise: true },
  { key: 'focusDistance', label: 'Focus distance', manualOf: 'focusMode' },
  { key: 'exposureMode', label: 'Exposure mode', advertise: true },
  { key: 'exposureCompensation', label: 'Exposure comp.', advertise: true },
  { key: 'exposureTime', label: 'Shutter', manualOf: 'exposureMode' },
  { key: 'iso', label: 'ISO', manualOf: 'exposureMode', advertise: true },
  { key: 'whiteBalanceMode', label: 'White balance', advertise: true },
  { key: 'colorTemperature', label: 'Colour temp.', manualOf: 'whiteBalanceMode' },
  { key: 'brightness', label: 'Brightness' },
  { key: 'contrast', label: 'Contrast' },
  { key: 'saturation', label: 'Saturation' },
  { key: 'sharpness', label: 'Sharpness' },
];

type AnyCapabilities = Record<string, unknown>;

function longEdge(size: { width: number; height: number }): number {
  return Math.max(size.width, size.height);
}

function shortEdge(size: { width: number; height: number }): number {
  return Math.min(size.width, size.height);
}

function sameSize(actual: { width: number; height: number }, mode: { width: number; height: number }): boolean {
  return longEdge(actual) === longEdge(mode) && shortEdge(actual) === shortEdge(mode);
}

function fpsReached(actual: ActualCapture, wanted: number): boolean {
  return actual.fps != null && actual.fps >= wanted - 1.5;
}

function megapixelLabel(w: number, h: number): string {
  const ratio = w / h;
  const aspect = Math.abs(ratio - 4 / 3) < 0.02 ? '4:3' : Math.abs(ratio - 16 / 9) < 0.02 ? '16:9' : `${w}×${h}`;
  return `${Math.round((w * h) / 1e6)} MP ${aspect}`;
}

function inferFacing(label: string): Facing {
  if (/\b(back|rear|environment|world)\b/i.test(label)) return 'environment';
  if (/\b(front|user|face|selfie|facetime)\b/i.test(label)) return 'user';
  return 'unknown';
}

function describeCameraError(err: unknown): CameraError {
  const name = errorName(err);
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') {
    return {
      code: 'denied',
      title: 'Camera access is blocked',
      detail:
        'Allow the camera for this site and try again. On iPhone: tap the page menu in the address bar → Website Settings → Camera → Allow, or Settings → Apps → Safari → Camera.',
    };
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
    return { code: 'not-found', title: 'No camera found', detail: 'This device did not offer a usable camera to the browser.' };
  }
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
    return {
      code: 'in-use',
      title: 'The camera could not be started',
      detail: 'Another app may be using it. Close other camera or video-call apps, then try again.',
    };
  }
  return { code: 'unknown', title: 'The camera could not be started', detail: errorMessage(err) };
}

/**
 * Owns the camera: one live video track, its capabilities and its settings.
 *
 * Resolution and frame rate are always requested with `ideal` constraints and
 * then read back from the track. The UI shows the read-back values, and
 * `modeNotice` explains any difference, so the app never claims a mode the
 * camera did not actually deliver.
 */
export class CameraController {
  readonly store: Store<CameraState>;
  readonly events = new Emitter<CameraEvents>();
  private track: MediaStreamTrack | null = null;
  private stream: MediaStream | null = null;
  /** What was last applied successfully. `fps: null` means the frame rate was left to the camera. */
  private applied: { width: number; height: number; fps: number | null } | null = null;
  private desiredControls: Record<string, number | boolean | string> = {};
  private readonly queue = new SerialQueue();
  private stopping = false;
  private needsRecovery = false;
  private pendingControlFlush = false;
  private disposed = false;

  constructor(initialMode: CaptureMode = SCAN_MODE) {
    this.store = new Store<CameraState>({
      status: 'idle',
      error: null,
      stream: null,
      devices: [],
      deviceId: null,
      deviceLabel: null,
      facing: 'unknown',
      requested: initialMode,
      actual: null,
      limits: null,
      resolutions: STANDARD_RESOLUTIONS.filter((r) => r.w <= 1920),
      frameRates: [24, 25, 30],
      controls: [],
      unavailableControls: [],
      modeNotice: null,
      interrupted: false,
      busy: false,
    });
    document.addEventListener('visibilitychange', this.onVisibility);
    navigator.mediaDevices?.addEventListener?.('devicechange', this.onDeviceChange);
    window.addEventListener('orientationchange', this.onRotate);
    screen.orientation?.addEventListener?.('change', this.onRotate);
  }

  get currentTrack(): MediaStreamTrack | null {
    return this.track;
  }

  dispose(): void {
    this.disposed = true;
    document.removeEventListener('visibilitychange', this.onVisibility);
    navigator.mediaDevices?.removeEventListener?.('devicechange', this.onDeviceChange);
    window.removeEventListener('orientationchange', this.onRotate);
    screen.orientation?.removeEventListener?.('change', this.onRotate);
    this.stop();
    this.events.clear();
  }

  /** Opens the camera. Resolves true when a live track is available. */
  start(options: { mode?: CaptureMode; deviceId?: string | null; facing?: Facing } = {}): Promise<boolean> {
    return this.queue.run(async () => {
      if (this.disposed) return false;
      if (!window.isSecureContext) {
        this.fail({
          code: 'insecure',
          title: 'Camera needs a secure page',
          detail: 'Open CAMLINK from its https:// address. Browsers refuse camera access on plain http pages.',
        });
        return false;
      }
      if (!navigator.mediaDevices?.getUserMedia) {
        this.fail({
          code: 'unsupported',
          title: 'This browser cannot open the camera',
          detail: 'Open CAMLINK in Safari (iPhone, iPad) or Chrome. In-app browsers often block camera access.',
        });
        return false;
      }
      const mode = options.mode ?? this.store.get().requested;
      this.store.set({ status: 'starting', error: null, requested: mode });
      try {
        await this.open(mode, { deviceId: options.deviceId ?? null, facing: options.facing ?? 'environment' });
        await this.settle(mode, 'resolution');
        return true;
      } catch (err) {
        log.error('getUserMedia failed:', err);
        this.fail(describeCameraError(err));
        return false;
      }
    });
  }

  /** Stops capture and releases the camera (the green indicator goes out). */
  stop(): void {
    this.stopping = true;
    this.releaseTrack();
    this.stopping = false;
    this.applied = null;
    this.store.set({ status: 'idle', stream: null, actual: null, interrupted: false, busy: false });
    this.events.emit('track', null);
  }

  /** Re-opens the same camera after the OS ended the track. */
  restart(): Promise<boolean> {
    const { deviceId, facing, requested } = this.store.get();
    return this.queue.run(async () => {
      if (this.disposed) return false;
      this.store.set({ busy: true, error: null });
      try {
        await this.open(requested, { deviceId, facing });
        await this.settle(requested, 'resolution');
        return true;
      } catch (err) {
        log.error('camera restart failed:', err);
        this.fail(describeCameraError(err));
        return false;
      } finally {
        this.store.set({ busy: false });
      }
    });
  }

  /**
   * Changes resolution and/or frame rate. `priority` says which of the two the
   * user just picked: when the camera cannot do both, that one wins and the
   * other is adjusted, with an explanation in `modeNotice`.
   */
  setMode(mode: CaptureMode, priority: 'resolution' | 'fps' = 'resolution'): Promise<void> {
    return this.queue.run(async () => {
      if (!this.track) {
        this.store.set({ requested: mode });
        return;
      }
      this.store.set({ busy: true, requested: mode });
      try {
        await this.settle(mode, priority);
      } finally {
        this.store.set({ busy: false });
      }
    });
  }

  selectDevice(deviceId: string): Promise<void> {
    return this.switchTo({ deviceId, facing: 'unknown' });
  }

  /** Front <-> rear. Uses facingMode rather than labels, which are localised on iOS. */
  flip(): Promise<void> {
    const { facing, devices, deviceId } = this.store.get();
    const target: Facing = facing === 'user' ? 'environment' : 'user';
    return this.queue.run(async () => {
      if (this.disposed) return;
      this.store.set({ busy: true });
      const mode = this.store.get().requested;
      try {
        try {
          await this.open(mode, { deviceId: null, facing: target, exactFacing: true });
        } catch (err) {
          // No camera facing that way (desktop webcams): cycle through the device list instead.
          const index = devices.findIndex((d) => d.id === deviceId);
          const next = devices.length > 1 ? devices[(index + 1) % devices.length] : undefined;
          if (!next) throw err;
          await this.open(mode, { deviceId: next.id, facing: 'unknown' });
        }
        await this.settle(mode, 'resolution');
      } catch (err) {
        log.warn('flip failed:', err);
        if (!this.track) this.fail(describeCameraError(err));
      } finally {
        this.store.set({ busy: false });
      }
    });
  }

  /** Sets a camera control (zoom, torch, focus…). Rapid changes coalesce to the latest value. */
  setControl(key: string, value: number | boolean | string): void {
    this.desiredControls[key] = value;
    const spec = CONTROL_SPECS.find((s) => s.key === key);
    // Moving a manual slider implies switching its parent control to manual.
    if (spec?.manualOf && this.controlOptions(spec.manualOf).includes('manual')) {
      this.desiredControls[spec.manualOf] = 'manual';
    }
    // Reflect the change at once so sliders do not snap back while the camera catches up.
    this.store.set({
      controls: this.store.get().controls.map((c) => (c.key === key ? { ...c, value } : c)),
    });
    if (this.pendingControlFlush) return;
    this.pendingControlFlush = true;
    void this.queue.run(async () => {
      this.pendingControlFlush = false;
      const track = this.track;
      if (!track || !this.applied) return;
      try {
        await track.applyConstraints(this.constraintsFor(this.applied));
      } catch (err) {
        log.warn(`control ${key} rejected:`, err);
      }
      this.readTrack();
    });
  }

  // ---------- internals ----------

  private switchTo(target: { deviceId: string | null; facing: Facing }): Promise<void> {
    return this.queue.run(async () => {
      if (this.disposed) return;
      this.store.set({ busy: true });
      const mode = this.store.get().requested;
      try {
        await this.open(mode, target);
        await this.settle(mode, 'resolution');
      } catch (err) {
        log.warn('camera switch failed:', err);
        if (!this.track) this.fail(describeCameraError(err));
      } finally {
        this.store.set({ busy: false });
      }
    });
  }

  private controlOptions(key: string): string[] {
    return this.store.get().controls.find((c) => c.key === key)?.options ?? [];
  }

  private constraintsFor(
    mode: { width: number; height: number; fps: number | null },
    device?: { deviceId: string | null; facing: Facing; exactFacing?: boolean },
  ): MediaTrackConstraints {
    const constraints: MediaTrackConstraints = {
      width: { ideal: mode.width },
      height: { ideal: mode.height },
    };
    if (mode.fps != null) constraints.frameRate = { ideal: mode.fps };
    if (device?.deviceId) constraints.deviceId = { exact: device.deviceId };
    else if (device && device.facing !== 'unknown') {
      constraints.facingMode = device.exactFacing ? { exact: device.facing } : { ideal: device.facing };
    }
    // Controls must ride along with every call: applyConstraints replaces the whole
    // constraint set, so omitting them would silently reset zoom or torch.
    if (Object.keys(this.desiredControls).length > 0) {
      constraints.advanced = [this.desiredControls as MediaTrackConstraintSet];
    }
    return constraints;
  }

  private async open(
    mode: CaptureMode,
    device: { deviceId: string | null; facing: Facing; exactFacing?: boolean },
  ): Promise<void> {
    // Controls belong to one lens; carrying zoom or torch over to another makes no sense.
    this.desiredControls = {};
    // iOS can only run one camera at a time: release the old track before asking for the next.
    this.stopping = true;
    this.releaseTrack();
    this.stopping = false;

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: this.constraintsFor(mode, device) });
    } catch (err) {
      if (errorName(err) !== 'OverconstrainedError' || device.exactFacing) throw err;
      log.warn('constraints refused, retrying with defaults');
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: device.deviceId ? { deviceId: { exact: device.deviceId } } : true,
      });
    }
    if (this.disposed) {
      for (const t of stream.getTracks()) t.stop();
      throw new Error('Camera controller was disposed');
    }
    const track = stream.getVideoTracks()[0];
    if (!track) throw new Error('The browser returned no video track');

    this.stream = stream;
    this.track = track;
    this.applied = { ...mode };
    track.addEventListener('ended', this.onTrackEnded);
    track.addEventListener('mute', this.onTrackMute);
    track.addEventListener('unmute', this.onTrackUnmute);

    await this.refreshDevices();
    const settings = track.getSettings();
    const fromSettings = settings.facingMode === 'user' || settings.facingMode === 'environment' ? settings.facingMode : null;
    const facing: Facing = fromSettings ?? (device.facing !== 'unknown' ? device.facing : inferFacing(track.label));
    this.store.set({
      status: 'live',
      error: null,
      stream,
      deviceId: settings.deviceId ?? device.deviceId,
      deviceLabel: track.label || null,
      facing,
      interrupted: track.muted,
    });
    this.readTrack();
    this.events.emit('track', track);
    log.info(`opened "${track.label}" ${settings.width}×${settings.height}@${settings.frameRate ?? '?'}`);
  }

  private releaseTrack(): void {
    const track = this.track;
    if (track) {
      track.removeEventListener('ended', this.onTrackEnded);
      track.removeEventListener('mute', this.onTrackMute);
      track.removeEventListener('unmute', this.onTrackUnmute);
    }
    for (const t of this.stream?.getTracks() ?? []) t.stop();
    this.track = null;
    this.stream = null;
  }

  private async tryApply(width: number, height: number, fps: number | null): Promise<ActualCapture | null> {
    const track = this.track;
    if (!track) return null;
    try {
      await track.applyConstraints(this.constraintsFor({ width, height, fps }));
      this.applied = { width, height, fps };
    } catch (err) {
      log.warn(`applyConstraints ${width}×${height}@${fps ?? 'auto'} rejected: ${errorMessage(err)}`);
    }
    // Some cameras need a moment before the new format shows up in getSettings().
    await sleep(60);
    return this.readActual();
  }

  /**
   * Finds the closest mode the camera really delivers. When resolution and
   * frame rate cannot both be met, the one named by `priority` is kept.
   */
  private async settle(mode: CaptureMode, priority: 'resolution' | 'fps'): Promise<void> {
    let result = await this.tryApply(mode.width, mode.height, mode.fps);
    if (!result) return;

    if (priority === 'resolution' && !sameSize(result, mode)) {
      // The camera gave up resolution to reach the frame rate. Ask for the size on its own.
      const sizeOnly = await this.tryApply(mode.width, mode.height, null);
      if (sizeOnly && sameSize(sizeOnly, mode)) result = sizeOnly;
    } else if (priority === 'fps' && !fpsReached(result, mode.fps)) {
      // The camera kept the size and capped the rate. Step the size down until the rate is reached.
      const smaller = STANDARD_RESOLUTIONS.filter((r) => r.w * r.h < mode.width * mode.height);
      let reached = false;
      for (const candidate of smaller) {
        const attempt = await this.tryApply(candidate.w, candidate.h, mode.fps);
        if (attempt && fpsReached(attempt, mode.fps)) {
          result = attempt;
          reached = true;
          break;
        }
      }
      if (!reached) result = (await this.tryApply(mode.width, mode.height, mode.fps)) ?? result;
    }

    this.readTrack();
    this.store.set({ modeNotice: this.explain(mode, result) });
    log.info(`mode ${mode.width}×${mode.height}@${mode.fps} → ${result.width}×${result.height}@${result.fps ?? '?'}`);
  }

  private explain(mode: CaptureMode, actual: ActualCapture): string | null {
    const sizeOk = sameSize(actual, mode);
    const fpsOk = actual.fps == null || Math.abs(actual.fps - mode.fps) <= 1.5;
    if (sizeOk && fpsOk) return null;
    const got = `${longEdge(actual)}×${shortEdge(actual)}${actual.fps != null ? ` at ${Math.round(actual.fps)} fps` : ''}`;
    if (sizeOk && !fpsOk) {
      return `${mode.fps} fps is not available at ${mode.width}×${mode.height} on this camera. Capturing ${got}.`;
    }
    if (!sizeOk && fpsOk) {
      return `${mode.width}×${mode.height} is not available at ${mode.fps} fps on this camera. Capturing ${got}.`;
    }
    return `This camera cannot deliver ${mode.width}×${mode.height} at ${mode.fps} fps. Capturing ${got}.`;
  }

  private readActual(): ActualCapture | null {
    const settings = this.track?.getSettings();
    if (!settings?.width || !settings.height) return null;
    return {
      width: settings.width,
      height: settings.height,
      fps: typeof settings.frameRate === 'number' ? settings.frameRate : null,
    };
  }

  /** Refreshes everything derived from the live track: actual mode, limits, option lists and controls. */
  private readTrack(): void {
    const track = this.track;
    if (!track) return;
    const settings = track.getSettings() as MediaTrackSettings & Record<string, unknown>;
    let caps: AnyCapabilities | null = null;
    try {
      caps = typeof track.getCapabilities === 'function' ? (track.getCapabilities() as AnyCapabilities) : null;
    } catch {
      caps = null;
    }

    const range = (value: unknown): { min?: number; max?: number; step?: number } | null =>
      value && typeof value === 'object' && !Array.isArray(value) ? (value as { min?: number; max?: number; step?: number }) : null;

    let limits: CaptureLimits | null = null;
    const w = range(caps?.width);
    const h = range(caps?.height);
    const f = range(caps?.frameRate);
    if (w?.max && h?.max) {
      limits = {
        maxLong: Math.max(w.max, h.max),
        maxShort: Math.min(w.max, h.max),
        minFps: f?.min ?? 1,
        maxFps: f?.max ?? 30,
      };
    }

    let resolutions: ResolutionOption[];
    let frameRates: number[];
    if (limits) {
      const { maxLong, maxShort, maxFps, minFps } = limits;
      resolutions = STANDARD_RESOLUTIONS.filter((r) => r.w <= maxLong && r.h <= maxShort);
      // Offer the sensor's own maximum too when it is larger than any standard video size (e.g. 4032×3024).
      const largest = resolutions[0];
      if (!largest || maxLong * maxShort > largest.w * largest.h * 1.05) {
        resolutions = [{ w: maxLong, h: maxShort, label: megapixelLabel(maxLong, maxShort) }, ...resolutions];
      }
      frameRates = STANDARD_FRAME_RATES.filter((r) => r <= Math.round(maxFps) && r >= Math.floor(minFps));
      if (frameRates.length === 0) frameRates = [Math.round(maxFps)];
    } else {
      // Capabilities unknown: offer the common modes and rely on the read-back to tell the truth.
      resolutions = STANDARD_RESOLUTIONS;
      frameRates = [24, 25, 30, 60];
    }

    const controls: RemoteControlDescriptor[] = [];
    const unavailable: string[] = [];
    for (const spec of CONTROL_SPECS) {
      // A manual value is only settable if its parent control can be switched to manual.
      // Safari reports a focusDistance range (the lens's minimum focus) but cannot set it.
      if (spec.manualOf) {
        const parent = caps?.[spec.manualOf];
        if (!Array.isArray(parent) || !parent.includes('manual')) continue;
      }
      const cap = caps?.[spec.key];
      const current = settings[spec.key];
      const desired = this.desiredControls[spec.key];
      const r = range(cap);
      if (r && typeof r.min === 'number' && typeof r.max === 'number' && r.max > r.min) {
        controls.push({
          key: spec.key,
          label: spec.label,
          kind: 'range',
          min: r.min,
          max: r.max,
          step: typeof r.step === 'number' && r.step > 0 ? r.step : (r.max - r.min) / 100,
          value: typeof desired === 'number' ? desired : typeof current === 'number' ? current : r.min,
        });
      } else if (Array.isArray(cap) && cap.length > 1 && cap.every((v) => typeof v === 'string')) {
        controls.push({
          key: spec.key,
          label: spec.label,
          kind: 'select',
          options: cap as string[],
          value: typeof desired === 'string' ? desired : typeof current === 'string' ? current : null,
        });
      } else if (cap === true || (Array.isArray(cap) && cap.includes(true))) {
        controls.push({
          key: spec.key,
          label: spec.label,
          kind: 'toggle',
          value: typeof desired === 'boolean' ? desired : current === true,
        });
      } else if (spec.advertise) {
        unavailable.push(spec.label);
      }
    }

    this.store.set({
      actual: this.readActual(),
      limits,
      resolutions,
      frameRates,
      controls,
      unavailableControls: unavailable,
    });
  }

  private async refreshDevices(): Promise<void> {
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      const cameras = all.filter((d) => d.kind === 'videoinput' && d.deviceId);
      this.store.set({
        devices: cameras.map((d, i) => ({ id: d.deviceId, label: d.label || `Camera ${i + 1}`, facing: inferFacing(d.label) })),
      });
    } catch (err) {
      log.warn('enumerateDevices failed:', err);
    }
  }

  private fail(error: CameraError): void {
    this.store.set({ status: 'error', error, stream: null, busy: false });
  }

  private readonly onDeviceChange = () => {
    void this.refreshDevices();
  };

  /** iOS rotates the delivered frames with the interface, swapping width and height shortly afterwards. */
  private readonly onRotate = () => {
    for (const delay of [150, 700]) {
      setTimeout(() => {
        const actual = this.readActual();
        if (actual) this.store.set({ actual });
      }, delay);
    }
  };

  private readonly onTrackEnded = () => {
    if (this.stopping || this.disposed) return;
    log.warn('camera track ended by the system');
    this.store.set({ interrupted: true });
    this.needsRecovery = true;
    if (document.visibilityState === 'visible') void this.recover();
  };

  private readonly onTrackMute = () => {
    if (this.stopping) return;
    log.warn('camera capture interrupted');
    this.store.set({ interrupted: true });
  };

  private readonly onTrackUnmute = () => {
    log.info('camera capture resumed');
    this.store.set({ interrupted: false });
  };

  private readonly onVisibility = () => {
    if (document.visibilityState !== 'visible' || !this.track) return;
    // iOS suspends capture in the background. Usually it resumes on its own; if it has not
    // after a moment (a known Home Screen app failure), re-open the camera.
    void (async () => {
      await sleep(1200);
      const track = this.track;
      if (!track || document.visibilityState !== 'visible') return;
      if (this.needsRecovery || track.readyState === 'ended' || track.muted) await this.recover();
    })();
  };

  private async recover(): Promise<void> {
    this.needsRecovery = false;
    log.info('re-opening the camera');
    const ok = await this.restart();
    if (ok) this.store.set({ interrupted: false });
  }
}
