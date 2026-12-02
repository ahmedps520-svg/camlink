export interface HistogramData {
  /** 256 bins each, raw pixel counts. */
  luma: Uint32Array;
  red: Uint32Array;
  green: Uint32Array;
  blue: Uint32Array;
  pixels: number;
  /** Share of pixels at the very top and bottom of the range, 0..1. */
  clippedHigh: number;
  clippedLow: number;
}

const SAMPLE_WIDTH = 256;

/**
 * Computes luma and RGB histograms from a down-sampled copy of the current
 * video frame. Down-sampling keeps the read-back small (about 37,000 pixels)
 * while leaving the distribution intact.
 */
export class HistogramSampler {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly luma = new Uint32Array(256);
  private readonly red = new Uint32Array(256);
  private readonly green = new Uint32Array(256);
  private readonly blue = new Uint32Array(256);

  constructor() {
    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
  }

  sample(video: HTMLVideoElement): HistogramData | null {
    const ctx = this.ctx;
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!ctx || !vw || !vh || video.readyState < 2) return null;
    const width = SAMPLE_WIDTH;
    const height = Math.max(2, Math.round((SAMPLE_WIDTH * vh) / vw));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    let data: Uint8ClampedArray;
    try {
      ctx.drawImage(video, 0, 0, width, height);
      data = ctx.getImageData(0, 0, width, height).data;
    } catch {
      return null;
    }
    const { luma, red, green, blue } = this;
    luma.fill(0);
    red.fill(0);
    green.fill(0);
    blue.fill(0);
    let high = 0;
    let low = 0;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i]!;
      const g = data[i + 1]!;
      const b = data[i + 2]!;
      // Rec. 709 luma, integer arithmetic.
      const y = (r * 54 + g * 183 + b * 19) >> 8;
      red[r]!++;
      green[g]!++;
      blue[b]!++;
      luma[y]!++;
      if (y >= 250) high++;
      else if (y <= 5) low++;
    }
    const pixels = data.length / 4;
    return { luma, red, green, blue, pixels, clippedHigh: high / pixels, clippedLow: low / pixels };
  }
}

/** Paints the histogram: luma as a filled shape, R/G/B as thin lines on top. */
export function drawHistogram(canvas: HTMLCanvasElement, data: HistogramData): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  // Ignore the two extreme bins when scaling so clipped highlights do not flatten everything else.
  let peak = 1;
  for (let i = 1; i < 255; i++) peak = Math.max(peak, data.luma[i]!, data.red[i]!, data.green[i]!, data.blue[i]!);
  // Square-root scale: small populations stay visible next to large ones.
  const scale = (count: number) => Math.min(1, Math.sqrt(count / peak));

  ctx.fillStyle = 'rgba(236,236,240,0.42)';
  ctx.beginPath();
  ctx.moveTo(0, h);
  for (let i = 0; i < 256; i++) ctx.lineTo((i / 255) * w, h - scale(data.luma[i]!) * (h - 1));
  ctx.lineTo(w, h);
  ctx.closePath();
  ctx.fill();

  ctx.lineWidth = Math.max(1, Math.round(w / 256));
  ctx.globalCompositeOperation = 'lighter';
  const channels: Array<[Uint32Array, string]> = [
    [data.red, 'rgba(255,82,71,0.85)'],
    [data.green, 'rgba(61,220,132,0.85)'],
    [data.blue, 'rgba(80,150,255,0.9)'],
  ];
  for (const [bins, style] of channels) {
    ctx.strokeStyle = style;
    ctx.beginPath();
    for (let i = 0; i < 256; i++) {
      const x = (i / 255) * w;
      const y = h - scale(bins[i]!) * (h - 1);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  ctx.globalCompositeOperation = 'source-over';
}
