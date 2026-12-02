import { createLogger } from '../util/log';

const log = createLogger('scopes');

export type PeakingColor = 'red' | 'green' | 'blue' | 'yellow' | 'white';
export type PeakingLevel = 'low' | 'medium' | 'high';

export interface ScopeOptions {
  peaking: boolean;
  peakingColor: PeakingColor;
  peakingLevel: PeakingLevel;
  zebra: boolean;
  /** Luma threshold, 0..1 (e.g. 0.95 for 95 %). */
  zebraLevel: number;
}

const PEAK_COLORS: Record<PeakingColor, [number, number, number]> = {
  red: [1, 0.16, 0.12],
  green: [0.2, 1, 0.3],
  blue: [0.25, 0.55, 1],
  yellow: [1, 0.9, 0.1],
  white: [1, 1, 1],
};

/** Gradient magnitude above which an edge counts as "in focus". Lower = more sensitive. */
const PEAK_THRESHOLDS: Record<PeakingLevel, number> = { low: 0.42, medium: 0.26, high: 0.15 };

const VERTEX_SHADER = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

/**
 * One pass draws both assists into a transparent overlay:
 *  - zebra: moving diagonal stripes wherever luma is at or above the threshold
 *  - peaking: a Sobel edge detector on luma, sampled at the video's own texel
 *    spacing so fine detail is judged at native resolution even when the
 *    picture is shown smaller than it was captured
 * Everything else stays fully transparent, so the untouched <video> shows through.
 */
const FRAGMENT_SHADER = `
precision mediump float;
varying vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uTexel;
uniform float uPeaking;
uniform float uPeakThreshold;
uniform vec3 uPeakColor;
uniform float uZebra;
uniform float uZebraLevel;
uniform float uTime;

float luma(vec2 uv) {
  return dot(texture2D(uTex, uv).rgb, vec3(0.2126, 0.7152, 0.0722));
}

void main() {
  vec4 color = vec4(0.0);
  float y = luma(vUv);

  if (uZebra > 0.5 && y >= uZebraLevel) {
    float stripe = mod(gl_FragCoord.x + gl_FragCoord.y + uTime * 30.0, 14.0);
    color = stripe < 7.0 ? vec4(0.0, 0.0, 0.0, 0.82) : vec4(0.55, 0.55, 0.55, 0.55);
  }

  if (uPeaking > 0.5) {
    float tl = luma(vUv + uTexel * vec2(-1.0,  1.0));
    float t  = luma(vUv + uTexel * vec2( 0.0,  1.0));
    float tr = luma(vUv + uTexel * vec2( 1.0,  1.0));
    float l  = luma(vUv + uTexel * vec2(-1.0,  0.0));
    float r  = luma(vUv + uTexel * vec2( 1.0,  0.0));
    float bl = luma(vUv + uTexel * vec2(-1.0, -1.0));
    float b  = luma(vUv + uTexel * vec2( 0.0, -1.0));
    float br = luma(vUv + uTexel * vec2( 1.0, -1.0));
    float gx = (tr + 2.0 * r + br) - (tl + 2.0 * l + bl);
    float gy = (tl + 2.0 * t + tr) - (bl + 2.0 * b + br);
    float edge = smoothstep(uPeakThreshold, uPeakThreshold * 1.5, length(vec2(gx, gy)));
    color = mix(color, vec4(uPeakColor, 1.0), edge);
  }

  // Premultiplied alpha output.
  gl_FragColor = vec4(color.rgb * color.a, color.a);
}`;

function compile(gl: WebGLRenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('Could not create shader');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader) ?? 'unknown error';
    gl.deleteShader(shader);
    throw new Error(`Shader compile failed: ${info}`);
  }
  return shader;
}

/** Largest backing-store edge. Beyond this the overlay costs fill-rate without showing more. */
const MAX_EDGE = 1920;

/**
 * GPU overlay for focus peaking and zebras. It reads the video as a texture and
 * never touches the stream itself: what is analysed is exactly what is shown.
 */
export class ScopeRenderer {
  private readonly gl: WebGLRenderingContext;
  private readonly program: WebGLProgram;
  private readonly texture: WebGLTexture;
  private readonly uniforms: Record<string, WebGLUniformLocation | null>;
  private readonly startedAt = performance.now();
  private lost = false;

  constructor(private readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl', {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('WebGL is not available');
    this.gl = gl;

    const program = gl.createProgram();
    if (!program) throw new Error('Could not create program');
    const vs = compile(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
    const fs = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`Program link failed: ${gl.getProgramInfoLog(program) ?? 'unknown error'}`);
    }
    this.program = program;
    gl.useProgram(program);

    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const aPos = gl.getAttribLocation(program, 'aPos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    const texture = gl.createTexture();
    if (!texture) throw new Error('Could not create texture');
    this.texture = texture;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);

    this.uniforms = {};
    for (const name of ['uTex', 'uTexel', 'uPeaking', 'uPeakThreshold', 'uPeakColor', 'uZebra', 'uZebraLevel', 'uTime']) {
      this.uniforms[name] = gl.getUniformLocation(program, name);
    }
    gl.uniform1i(this.uniforms.uTex!, 0);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 0);

    canvas.addEventListener('webglcontextlost', this.onLost);
    canvas.addEventListener('webglcontextrestored', this.onRestored);
  }

  /** True after the GPU dropped the context; the owner should create a new renderer. */
  get contextLost(): boolean {
    return this.lost;
  }

  /** Sizes the backing store for the given on-screen size, capped at the video's own resolution. */
  resize(cssWidth: number, cssHeight: number, videoWidth: number, videoHeight: number): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    let width = Math.min(Math.round(cssWidth * dpr), videoWidth);
    let height = Math.min(Math.round(cssHeight * dpr), videoHeight);
    const scale = Math.min(1, MAX_EDGE / Math.max(width, height, 1));
    width = Math.max(2, Math.round(width * scale));
    height = Math.max(2, Math.round(height * scale));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
  }

  render(video: HTMLVideoElement, options: ScopeOptions): void {
    if (this.lost) return;
    const gl = this.gl;
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh || video.readyState < 2) return;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    try {
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
    } catch (err) {
      log.warn('video frame could not be uploaded to the GPU:', err);
      return;
    }
    gl.uniform2f(this.uniforms.uTexel!, 1 / vw, 1 / vh);
    gl.uniform1f(this.uniforms.uPeaking!, options.peaking ? 1 : 0);
    gl.uniform1f(this.uniforms.uPeakThreshold!, PEAK_THRESHOLDS[options.peakingLevel]);
    const [r, g, b] = PEAK_COLORS[options.peakingColor];
    gl.uniform3f(this.uniforms.uPeakColor!, r, g, b);
    gl.uniform1f(this.uniforms.uZebra!, options.zebra ? 1 : 0);
    gl.uniform1f(this.uniforms.uZebraLevel!, options.zebraLevel);
    gl.uniform1f(this.uniforms.uTime!, (performance.now() - this.startedAt) / 1000);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  clear(): void {
    if (this.lost) return;
    this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    this.gl.clear(this.gl.COLOR_BUFFER_BIT);
  }

  dispose(): void {
    this.canvas.removeEventListener('webglcontextlost', this.onLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onRestored);
    if (!this.lost) {
      this.gl.deleteTexture(this.texture);
      this.gl.deleteProgram(this.program);
    }
  }

  private readonly onLost = (event: Event) => {
    event.preventDefault();
    this.lost = true;
    log.warn('WebGL context lost');
  };

  private readonly onRestored = () => {
    log.info('WebGL context restored');
  };
}

export function webglAvailable(): boolean {
  try {
    const canvas = document.createElement('canvas');
    return Boolean(canvas.getContext('webgl'));
  } catch {
    return false;
  }
}
