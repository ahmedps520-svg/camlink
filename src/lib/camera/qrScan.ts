import QrScanner from 'qr-scanner';

export interface ScanHit {
  text: string;
  /** Corner points in video pixel coordinates. */
  corners: Array<{ x: number; y: number }>;
  frame: { width: number; height: number };
}

/** Longest edge handed to the decoder. Plenty for a pairing code, and far cheaper than decoding 4K frames. */
const MAX_DECODE_EDGE = 900;

/**
 * Scans frames of an existing <video> for QR codes.
 *
 * The scanner does not open its own camera: it reads the preview that the
 * CameraController already owns, so the same stream goes on to be transmitted
 * and the user is asked for camera permission exactly once.
 * Decoding uses the native BarcodeDetector where the browser has one and a
 * Web Worker otherwise (Safari), so the preview never stutters.
 */
export class QrScanLoop {
  private engine: ReturnType<typeof QrScanner.createQrEngine> | null = null;
  private readonly canvas = document.createElement('canvas');
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private busy = false;

  constructor(
    private readonly video: HTMLVideoElement,
    private readonly onHit: (hit: ScanHit) => void,
    private readonly intervalMs = 140,
  ) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    this.engine ??= QrScanner.createQrEngine();
    this.schedule(0);
  }

  /** Pauses scanning but keeps the decoder warm. */
  pause(): void {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  stop(): void {
    this.pause();
    const engine = this.engine;
    this.engine = null;
    void engine?.then((e) => {
      if (typeof Worker !== 'undefined' && e instanceof Worker) e.terminate();
    });
  }

  private schedule(delay: number): void {
    if (!this.running) return;
    this.timer = setTimeout(() => void this.tick(), delay);
  }

  private async tick(): Promise<void> {
    if (!this.running) return;
    const video = this.video;
    const width = video.videoWidth;
    const height = video.videoHeight;
    if (this.busy || video.readyState < 2 || !width || !height || document.visibilityState !== 'visible') {
      this.schedule(this.intervalMs);
      return;
    }
    this.busy = true;
    const scale = Math.min(1, MAX_DECODE_EDGE / Math.max(width, height));
    try {
      const result = await QrScanner.scanImage(video, {
        qrEngine: this.engine,
        canvas: this.canvas,
        returnDetailedScanResult: true,
        alsoTryWithoutScanRegion: false,
        scanRegion: {
          x: 0,
          y: 0,
          width,
          height,
          downScaledWidth: Math.round(width * scale),
          downScaledHeight: Math.round(height * scale),
        },
      });
      if (this.running && result?.data) this.onHit({ text: result.data, corners: result.cornerPoints, frame: { width, height } });
    } catch {
      /* no code in this frame */
    } finally {
      this.busy = false;
      this.schedule(this.intervalMs);
    }
  }
}
