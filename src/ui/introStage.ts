import {
  loadCityGeometry,
  type FootprintGeometryDataset,
  type Point2D,
} from '../data/geometryLoader';
import { RAINFALL_DATASETS } from '../data/rainfall';
import { type RoofId } from '../data/scenario';
import { formatLitres } from '../data/volume';
import {
  createDefaultSiteConfigs,
  simulateNetwork,
  type RetrofitPlan,
  type SimulationSummary,
} from '../model/network';
import { buildSimulatorDirectUrl } from './introUrl';

export interface IntroEnterOptions {
  readonly immediate: boolean;
}

export interface IntroStageCallbacks {
  readonly getSimulatorMapRect: () => DOMRect | null;
  readonly onPrepareSimulator: () => void;
  readonly onEnterSimulator: (options: IntroEnterOptions) => void;
}

interface Viewport {
  readonly scale: number;
  readonly centerX: number;
  readonly centerY: number;
  readonly worldMidX: number;
  readonly worldMidY: number;
  readonly width: number;
  readonly height: number;
}

interface RouteSegment {
  readonly id: string;
  readonly kind: 'teal' | 'amber' | 'reuse';
  readonly p0: Point2D;
  readonly p1: Point2D;
  readonly weight: number;
  readonly phase: 'storm1' | 'dry' | 'storm2' | 'both';
}

interface Particle {
  x: number;
  y: number;
  burstVx: number;
  burstVy: number;
  routeIndex: number;
  t: number;
  speed: number;
  size: number;
  kind: 'teal' | 'amber' | 'reuse';
  alpha: number;
  seed: number;
}

const PITCH_Y = 0.78;
const HEIGHT_PX_SCALE = 0.75;
const ROOF_ORDER: readonly RoofId[] = ['A', 'B', 'C', 'D'];

const DURATION_MS = 6000;
const DROP_HIT_MS = 320;
const RIPPLE_END_MS = 1650;
const SETTLE_DURATION_MS = 580;

/**
 * An illustrative, within-budget Oakville layout ($74k of $130k) used for the intro
 * narrative. Leaves the higher-performing Oakville layouts for visitors to discover
 * inside the simulator.
 */
export const INTRO_POSSIBLE_PLAN: RetrofitPlan = {
  controls: {
    A: 'cistern_20',
    B: 'cistern_40',
    C: 'none',
    D: 'none',
  },
  installRainGarden: false,
};

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function easeOutCubic(t: number): number {
  const c = clamp01(t);
  return 1 - Math.pow(1 - c, 3);
}

function easeInOutCubic(t: number): number {
  const c = clamp01(t);
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function computeIntroViewport(
  dataset: FootprintGeometryDataset,
  width: number,
  height: number,
): Viewport {
  const { minX, maxX, minY, maxY } = dataset.boundsMeters;
  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, (maxY - minY) * PITCH_Y);
  const isWide = width >= 960;
  const usableW = isWide ? Math.max(220, width * 0.52) : Math.max(200, width - 52);
  const usableH = isWide ? Math.max(220, height - 120) : Math.max(170, height * 0.34);
  const scale = Math.min(usableW / spanX, usableH / spanY);

  return {
    scale,
    centerX: isWide ? width * 0.67 : width * 0.5,
    centerY: isWide ? height * 0.5 : height * 0.53,
    worldMidX: (minX + maxX) / 2,
    worldMidY: (minY + maxY) / 2,
    width,
    height,
  };
}

function computeTargetSimulatorViewport(
  dataset: FootprintGeometryDataset,
  targetRect: DOMRect,
): Viewport {
  const padX = 128;
  const padY = 138;
  const usableW = Math.max(160, targetRect.width - padX);
  const usableH = Math.max(160, targetRect.height - padY);
  const { minX, maxX, minY, maxY } = dataset.boundsMeters;
  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, (maxY - minY) * PITCH_Y);
  const scale = Math.min(usableW / spanX, usableH / spanY);

  return {
    scale,
    centerX: targetRect.left + targetRect.width / 2,
    centerY: targetRect.top + targetRect.height / 2,
    worldMidX: (minX + maxX) / 2,
    worldMidY: (minY + maxY) / 2,
    width: targetRect.width,
    height: targetRect.height,
  };
}

function toGroundPoint(pt: Point2D, vp: Viewport): Point2D {
  return [
    vp.centerX + (pt[0] - vp.worldMidX) * vp.scale,
    vp.centerY - (pt[1] - vp.worldMidY) * PITCH_Y * vp.scale,
  ];
}

function toRoofPoint(pt: Point2D, heightM: number, vp: Viewport): Point2D {
  const [gx, gy] = toGroundPoint(pt, vp);
  return [gx, gy - heightM * vp.scale * HEIGHT_PX_SCALE];
}

function distortScreenPoint(
  pt: Point2D,
  impact: Point2D,
  rippleAgeSec: number,
  width: number,
): Point2D {
  if (rippleAgeSec <= 0 || rippleAgeSec >= 1.35) return pt;
  const dx = pt[0] - impact[0];
  const dy = pt[1] - impact[1];
  const dist = Math.hypot(dx, dy);
  if (dist < 1e-3) return pt;
  const normDist = dist / Math.max(320, width * 0.45);
  const waveRadius = rippleAgeSec * 0.85;
  const ringDist = normDist - waveRadius;
  const envelope =
    Math.exp(-Math.pow(ringDist / 0.14, 2)) *
    Math.exp(-rippleAgeSec * 2.0) *
    clamp01(rippleAgeSec / 0.08);
  const disp = Math.sin(ringDist * 38) * envelope * 16;
  return [pt[0] + (dx / dist) * disp, pt[1] + (dy / dist) * disp];
}

function subdividePath(points: readonly Point2D[], maxSegPx = 16): Point2D[] {
  if (points.length < 2) return [...points];
  const out: Point2D[] = [points[0]];
  for (let i = 0; i < points.length - 1; i++) {
    const [x0, y0] = points[i];
    const [x1, y1] = points[i + 1];
    const len = Math.hypot(x1 - x0, y1 - y0);
    const steps = Math.max(1, Math.ceil(len / maxSegPx));
    for (let s = 1; s <= steps; s++) {
      const f = s / steps;
      out.push([x0 + (x1 - x0) * f, y0 + (y1 - y0) * f]);
    }
  }
  return out;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

interface WebGLRippleContext {
  readonly gl: WebGLRenderingContext;
  readonly program: WebGLProgram;
  readonly texture: WebGLTexture;
  readonly uResolution: WebGLUniformLocation | null;
  readonly uImpact: WebGLUniformLocation | null;
  readonly uRippleAge: WebGLUniformLocation | null;
  readonly uRippleActive: WebGLUniformLocation | null;
}

const VERT_SRC = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAG_SRC = `
precision mediump float;
uniform sampler2D u_tex;
uniform vec2 u_resolution;
uniform vec2 u_impact;
uniform float u_rippleAge;
uniform float u_rippleActive;
varying vec2 v_uv;

void main() {
  vec2 uv = vec2(v_uv.x, 1.0 - v_uv.y);
  float highlight = 0.0;

  if (u_rippleActive > 0.5 && u_rippleAge > 0.0 && u_rippleAge < 1.38) {
    float aspect = u_resolution.x / max(1.0, u_resolution.y);
    vec2 diff = (uv - u_impact) * vec2(aspect, 1.0);
    float dist = length(diff);
    vec2 dir = dist > 0.0001 ? diff / dist : vec2(0.0, 0.0);

    float rWave = u_rippleAge * 0.72;
    float ring1 = exp(-pow((dist - rWave) / 0.09, 2.0));
    float ring2 = exp(-pow((dist - rWave * 0.65) / 0.065, 2.0)) * 0.55;
    float fade = exp(-u_rippleAge * 2.05) * smoothstep(0.0, 0.07, u_rippleAge);

    float wave1 = sin((dist - rWave) * 56.0) * ring1;
    float wave2 = sin((dist - rWave * 0.65) * 44.0) * ring2;
    float displacement = (wave1 + wave2) * fade * 0.017;

    uv += dir * displacement / vec2(aspect, 1.0);
    highlight = max(0.0, (wave1 + wave2 * 0.6) * fade) * 0.55;
  }

  vec4 base = texture2D(u_tex, clamp(uv, 0.001, 0.999));
  vec3 caustic = vec3(0.18, 0.82, 0.78) * highlight;
  gl_FragColor = vec4(base.rgb + caustic, 1.0);
}
`;

function initWebGLRipple(canvas: HTMLCanvasElement): WebGLRippleContext | null {
  const gl = canvas.getContext('webgl', { alpha: false, antialias: true });
  if (!gl) return null;

  const compile = (type: number, source: string): WebGLShader | null => {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  };

  const vs = compile(gl.VERTEX_SHADER, VERT_SRC);
  const fs = compile(gl.FRAGMENT_SHADER, FRAG_SRC);
  if (!vs || !fs) return null;

  const program = gl.createProgram();
  if (!program) return null;
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }

  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
    gl.STATIC_DRAW,
  );
  const posLoc = gl.getAttribLocation(program, 'a_pos');
  gl.enableVertexAttribArray(posLoc);
  gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

  const texture = gl.createTexture();
  if (!texture) return null;
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

  gl.useProgram(program);
  return {
    gl,
    program,
    texture,
    uResolution: gl.getUniformLocation(program, 'u_resolution'),
    uImpact: gl.getUniformLocation(program, 'u_impact'),
    uRippleAge: gl.getUniformLocation(program, 'u_rippleAge'),
    uRippleActive: gl.getUniformLocation(program, 'u_rippleActive'),
  };
}

export class IntroStage {
  private readonly host: HTMLElement;
  private readonly callbacks: IntroStageCallbacks;
  private readonly dataset: FootprintGeometryDataset;
  private readonly simulation: SimulationSummary;
  private readonly reducedMotion: boolean;

  private containerEl!: HTMLElement;
  private mapCanvasEl!: HTMLCanvasElement;
  private fxCanvasEl!: HTMLCanvasElement;
  private fxCtx!: CanvasRenderingContext2D;
  private offscreenMapCanvas: HTMLCanvasElement;
  private offscreenMapCtx: CanvasRenderingContext2D;
  private glCtx: WebGLRippleContext | null = null;
  private fallback2dCtx: CanvasRenderingContext2D | null = null;

  private launchBtn!: HTMLButtonElement;
  private skipLink!: HTMLAnchorElement;
  private replayBtn!: HTMLButtonElement;
  private captionEls: HTMLElement[] = [];
  private progressFillEl!: HTMLElement;

  private cssWidth = 1280;
  private cssHeight = 720;
  private dpr = 1;
  private baseMapDirty = true;

  private rafId: number | null = null;
  private startTime = 0;
  private lastFrameMs = 0;
  private activeCaptionIndex = 0;
  private particles: Particle[] = [];
  private routes: RouteSegment[] = [];

  private isEntering = false;
  private settleStartMs = 0;
  private settleTargetVp: Viewport | null = null;
  private disposed = false;
  private resizeObserver: ResizeObserver | null = null;

  constructor(host: HTMLElement, callbacks: IntroStageCallbacks) {
    this.host = host;
    this.callbacks = callbacks;
    this.dataset = loadCityGeometry('oakville');
    this.simulation = simulateNetwork(
      createDefaultSiteConfigs('oakville'),
      INTRO_POSSIBLE_PLAN,
      RAINFALL_DATASETS.two_storm_teaching,
      false,
    );
    this.reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    this.offscreenMapCanvas = document.createElement('canvas');
    const offCtx = this.offscreenMapCanvas.getContext('2d');
    if (!offCtx) throw new Error('2D context unavailable');
    this.offscreenMapCtx = offCtx;

    this.mountDom();
    this.setupCanvases();
    this.initParticles();

    if (this.reducedMotion) {
      this.setActiveCaption(2, 1);
      this.renderFrame(DURATION_MS + 100, performance.now());
    } else {
      this.startTime = performance.now();
      this.lastFrameMs = this.startTime;
      this.tick(this.startTime);
    }
  }

  private mountDom(): void {
    const directHref = buildSimulatorDirectUrl(window.location, 'oakville');
    this.containerEl = document.createElement('section');
    this.containerEl.id = 'intro-stage';
    this.containerEl.className = 'intro-stage';
    this.containerEl.setAttribute('aria-label', 'Catchment Shift introduction');

    this.containerEl.innerHTML = `
      <canvas id="intro-map-canvas" class="intro-canvas intro-canvas--map" aria-hidden="true"></canvas>
      <canvas id="intro-fx-canvas" class="intro-canvas intro-canvas--fx" aria-hidden="true"></canvas>
      <div class="intro-scrim" aria-hidden="true"></div>

      <div class="intro-ui">
        <header class="intro-topbar">
          <div class="intro-location-pill">
            <span class="intro-dot" aria-hidden="true"></span>
            <span>Oakville · Speers Rd &amp; Cross Ave</span>
          </div>
          <a id="intro-skip-link" class="intro-skip-link" href="${directHref}">Skip intro</a>
        </header>

        <div class="intro-body">
          <div class="intro-copy">
            <div class="intro-eyebrow">Catchment Shift</div>
            <h1 class="intro-title">Where should a city put its rainwater tanks?</h1>
            <p class="intro-lead">Follow runoff on a real city block, compare tank layouts across two storms, and find a plan that fits your budget.</p>

            <div class="intro-actions">
              <button type="button" id="intro-launch-btn" class="intro-launch-btn">
                <span>Launch simulator</span>
                <span class="intro-arrow" aria-hidden="true">→</span>
              </button>
              <button type="button" id="intro-replay-btn" class="intro-replay-btn" hidden>Replay 6s intro</button>
            </div>
          </div>

          <aside class="intro-captions" aria-label="Story sequence">
            <div class="intro-progress-track" aria-hidden="true">
              <div id="intro-progress-fill" class="intro-progress-fill"></div>
            </div>
            <ol class="intro-caption-list">
              <li class="intro-caption is-active" data-caption="0">
                <span class="intro-caption-marker" aria-hidden="true"></span>
                <span>Follow the runoff as water moves from roofs toward the drain.</span>
              </li>
              <li class="intro-caption" data-caption="1">
                <span class="intro-caption-marker" aria-hidden="true"></span>
                <span>See what changes between storms as water reuse frees space in the tanks.</span>
              </li>
              <li class="intro-caption" data-caption="2">
                <span class="intro-caption-marker" aria-hidden="true"></span>
                <span>Find the best plan for your budget as the map highlights a possible layout.</span>
              </li>
            </ol>
          </aside>
        </div>
      </div>
    `;

    this.host.appendChild(this.containerEl);

    this.mapCanvasEl = this.containerEl.querySelector('#intro-map-canvas')!;
    this.fxCanvasEl = this.containerEl.querySelector('#intro-fx-canvas')!;
    this.fxCtx = this.fxCanvasEl.getContext('2d')!;
    this.launchBtn = this.containerEl.querySelector('#intro-launch-btn')!;
    this.skipLink = this.containerEl.querySelector('#intro-skip-link')!;
    this.replayBtn = this.containerEl.querySelector('#intro-replay-btn')!;
    this.progressFillEl = this.containerEl.querySelector('#intro-progress-fill')!;
    this.captionEls = Array.from(this.containerEl.querySelectorAll<HTMLElement>('[data-caption]'));

    this.launchBtn.addEventListener('click', () => this.handleLaunchClick());
    this.skipLink.addEventListener('click', (event) => {
      event.preventDefault();
      this.finishIntoSimulator(true);
    });
    this.replayBtn.addEventListener('click', () => this.replayIntro());
  }

  private setupCanvases(): void {
    this.glCtx = initWebGLRipple(this.mapCanvasEl);
    if (!this.glCtx) {
      this.fallback2dCtx = this.mapCanvasEl.getContext('2d');
    }

    const resize = () => {
      const rect = this.containerEl.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      this.dpr = Math.min(window.devicePixelRatio || 1, 2);
      this.cssWidth = rect.width;
      this.cssHeight = rect.height;

      const pxW = Math.round(rect.width * this.dpr);
      const pxH = Math.round(rect.height * this.dpr);
      this.mapCanvasEl.width = pxW;
      this.mapCanvasEl.height = pxH;
      this.fxCanvasEl.width = pxW;
      this.fxCanvasEl.height = pxH;
      this.offscreenMapCanvas.width = pxW;
      this.offscreenMapCanvas.height = pxH;

      this.fxCtx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      this.offscreenMapCtx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      if (this.fallback2dCtx) {
        this.fallback2dCtx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      }
      if (this.glCtx) {
        this.glCtx.gl.viewport(0, 0, pxW, pxH);
      }

      this.baseMapDirty = true;
      this.rebuildRoutes(computeIntroViewport(this.dataset, this.cssWidth, this.cssHeight));
      if (this.reducedMotion) {
        this.renderFrame(DURATION_MS + 100, performance.now());
      }
    };

    resize();
    this.resizeObserver = new ResizeObserver(resize);
    this.resizeObserver.observe(this.containerEl);
  }

  private getImpactPoint(vp: Viewport): Point2D {
    const bCenter = this.dataset.footprints.B.centroidMeters;
    const cCenter = this.dataset.footprints.C.centroidMeters;
    const mid: Point2D = [(bCenter[0] + cCenter[0]) * 0.5, (bCenter[1] + cCenter[1]) * 0.5 + 8];
    return toGroundPoint(mid, vp);
  }

  private rebuildRoutes(vp: Viewport): void {
    const bd = this.dataset.blockDrainage;
    const roofPt = (id: RoofId): Point2D =>
      toRoofPoint(
        this.dataset.footprints[id].centroidMeters,
        this.dataset.footprints[id].schematicHeightM,
        vp,
      );
    const tankPt = (id: RoofId): Point2D => {
      const [rx, ry] = roofPt(id);
      return [rx, ry - 20];
    };
    const reusePt = (id: RoofId): Point2D => {
      const [rx, ry] = roofPt(id);
      return [rx + 26, ry + 8];
    };
    const southDrain = toGroundPoint(bd.southBasinCenterMeters, vp);
    const northOutlet = toGroundPoint(bd.northOutletCenterMeters, vp);
    const pavedPt = toGroundPoint(bd.pavedLotCenterMeters, vp);

    this.routes = [
      // Teal capture paths into Roof A (20k) and Roof B (40k)
      { id: 'A-tank', kind: 'teal', p0: roofPt('A'), p1: tankPt('A'), weight: 1.0, phase: 'both' },
      { id: 'B-tank', kind: 'teal', p0: roofPt('B'), p1: tankPt('B'), weight: 1.5, phase: 'both' },
      // Reuse drawdown paths during dry gap
      { id: 'B-reuse', kind: 'reuse', p0: tankPt('B'), p1: reusePt('B'), weight: 1.6, phase: 'dry' },
      { id: 'A-reuse', kind: 'reuse', p0: tankPt('A'), p1: reusePt('A'), weight: 0.9, phase: 'dry' },
      // Amber runoff paths toward the drain
      { id: 'C-drain', kind: 'amber', p0: roofPt('C'), p1: southDrain, weight: 1.7, phase: 'both' },
      { id: 'D-drain', kind: 'amber', p0: roofPt('D'), p1: southDrain, weight: 1.2, phase: 'both' },
      { id: 'P1-drain', kind: 'amber', p0: pavedPt, p1: southDrain, weight: 1.1, phase: 'both' },
      { id: 'B-bypass', kind: 'amber', p0: roofPt('B'), p1: southDrain, weight: 0.7, phase: 'both' },
      { id: 'A-outlet', kind: 'amber', p0: roofPt('A'), p1: northOutlet, weight: 1.0, phase: 'both' },
      { id: 'drain-outlet', kind: 'amber', p0: southDrain, p1: northOutlet, weight: 1.5, phase: 'both' },
    ];
  }

  private initParticles(): void {
    const count = 136;
    const activeStormRoutes = [0, 1, 4, 5, 6, 7, 8, 9];
    this.particles = [];
    for (let i = 0; i < count; i++) {
      const routeIdx = activeStormRoutes[i % activeStormRoutes.length];
      const angle = (i / count) * Math.PI * 2 + (i % 5) * 0.23;
      const speed = 110 + ((i * 37) % 160);
      this.particles.push({
        x: 0,
        y: 0,
        burstVx: Math.cos(angle) * speed,
        burstVy: Math.sin(angle) * speed * PITCH_Y,
        routeIndex: routeIdx,
        t: (i * 0.137) % 1,
        speed: 0.38 + ((i * 19) % 24) * 0.014,
        size: routeIdx <= 1 ? 2.8 : 2.5,
        kind: routeIdx <= 1 ? 'teal' : 'amber',
        alpha: 0.85,
        seed: i,
      });
    }
  }

  private renderOffscreenBaseMap(
    ctx: CanvasRenderingContext2D,
    vp: Viewport,
    impactPt: Point2D | null,
    rippleAgeSec: number,
  ): void {
    const w = this.cssWidth;
    const h = this.cssHeight;
    const distort = (pt: Point2D): Point2D =>
      impactPt ? distortScreenPoint(pt, impactPt, rippleAgeSec, w) : pt;

    // Deep dark navy canvas background
    const bg = ctx.createRadialGradient(vp.centerX, vp.centerY, 40, vp.centerX, vp.centerY, Math.max(w, h) * 0.78);
    bg.addColorStop(0, '#0f233c');
    bg.addColorStop(0.55, '#091627');
    bg.addColorStop(1, '#050c17');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // Subtle Oakville terrain contours
    ctx.save();
    ctx.lineWidth = 0.85;
    ctx.strokeStyle = 'rgba(94, 184, 190, 0.09)';
    for (const contour of this.dataset.contextContours) {
      for (const path of contour.pathsMeters) {
        const pts = impactPt
          ? subdividePath(path.map((p) => toGroundPoint(p, vp)), 22).map(distort)
          : path.map((p) => toGroundPoint(p, vp));
        if (pts.length < 2) continue;
        ctx.beginPath();
        pts.forEach(([x, y], idx) => (idx === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
        ctx.stroke();
      }
    }
    ctx.restore();

    // Actual Oakville streets (faint luminous outlines)
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const street of this.dataset.contextStreets) {
      for (const path of street.pathsMeters) {
        const rawPts = path.map((p) => toGroundPoint(p, vp));
        const pts = impactPt ? subdividePath(rawPts, 16).map(distort) : rawPts;
        if (pts.length < 2) continue;

        ctx.strokeStyle = 'rgba(126, 173, 212, 0.16)';
        ctx.lineWidth = Math.max(4, 8.5 * vp.scale);
        ctx.beginPath();
        pts.forEach(([x, y], idx) => (idx === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
        ctx.stroke();

        ctx.strokeStyle = 'rgba(186, 220, 245, 0.24)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        pts.forEach(([x, y], idx) => (idx === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
        ctx.stroke();
      }
    }
    ctx.restore();

    // Context buildings (faint outlines)
    ctx.save();
    for (const b of this.dataset.contextBuildings) {
      const ring = b.ringsMeters[0];
      if (!ring || ring.length < 3) continue;
      const gPts = ring.map((p) => distort(toGroundPoint(p, vp)));
      if (gPts[0][0] < -140 || gPts[0][0] > w + 140 || gPts[0][1] < -140 || gPts[0][1] > h + 140) {
        continue;
      }
      ctx.beginPath();
      gPts.forEach(([x, y], idx) => (idx === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
      ctx.closePath();
      ctx.fillStyle = 'rgba(110, 152, 188, 0.06)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(148, 188, 222, 0.18)';
      ctx.lineWidth = 0.9;
      ctx.stroke();
    }
    ctx.restore();

    // Paved lot P1 & Candidate garden zone G1 (faint outlines)
    const bd = this.dataset.blockDrainage;
    ctx.save();
    ctx.setLineDash([4, 4]);
    const pavedPts = bd.pavedLotRingMeters.map((p) => distort(toGroundPoint(p, vp)));
    ctx.beginPath();
    pavedPts.forEach(([x, y], idx) => (idx === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.closePath();
    ctx.fillStyle = 'rgba(148, 163, 184, 0.08)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.26)';
    ctx.lineWidth = 1;
    ctx.stroke();

    const gardenPts = bd.gardenZoneRingMeters.map((p) => distort(toGroundPoint(p, vp)));
    ctx.beginPath();
    gardenPts.forEach(([x, y], idx) => (idx === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.closePath();
    ctx.fillStyle = 'rgba(34, 197, 94, 0.07)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(74, 222, 128, 0.32)';
    ctx.stroke();
    ctx.restore();

    // Candidate roofs A, B, C, D (faint extruded outlines)
    const orderedRoofs = [...ROOF_ORDER].sort(
      (a, b) => this.dataset.footprints[b].centroidMeters[1] - this.dataset.footprints[a].centroidMeters[1],
    );
    for (const roofId of orderedRoofs) {
      const fp = this.dataset.footprints[roofId];
      for (const ring of fp.ringsMeters) {
        const gPts = (impactPt ? subdividePath(ring.map((p) => toGroundPoint(p, vp)), 14) : ring.map((p) => toGroundPoint(p, vp))).map(distort);
        const rPts = (impactPt ? subdividePath(ring.map((p) => toRoofPoint(p, fp.schematicHeightM, vp)), 14) : ring.map((p) => toRoofPoint(p, fp.schematicHeightM, vp))).map(distort);

        ctx.save();
        ctx.fillStyle = 'rgba(22, 46, 74, 0.6)';
        for (let i = 0; i < gPts.length - 1; i++) {
          ctx.beginPath();
          ctx.moveTo(gPts[i][0], gPts[i][1]);
          ctx.lineTo(gPts[i + 1][0], gPts[i + 1][1]);
          ctx.lineTo(rPts[i + 1][0], rPts[i + 1][1]);
          ctx.lineTo(rPts[i][0], rPts[i][1]);
          ctx.closePath();
          ctx.fill();
        }
        ctx.beginPath();
        rPts.forEach(([x, y], idx) => (idx === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
        ctx.closePath();
        ctx.fillStyle = 'rgba(18, 40, 68, 0.78)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(176, 218, 240, 0.45)';
        ctx.lineWidth = 1.25;
        ctx.stroke();
        ctx.restore();
      }
    }

    // Subtle Oakville street labels
    this.drawFaintStreetLabels(ctx, vp, distort);
  }

  private drawFaintStreetLabels(
    ctx: CanvasRenderingContext2D,
    vp: Viewport,
    distort: (pt: Point2D) => Point2D,
  ): void {
    const labeled = new Set<string>();
    ctx.save();
    ctx.font = '600 9.5px var(--sans), system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(176, 208, 232, 0.42)';

    for (const street of this.dataset.contextStreets) {
      const name = street.name;
      if (!name || labeled.has(name)) continue;
      const path = street.pathsMeters[0];
      if (!path || path.length < 2) continue;

      let best: { mx: number; my: number; angle: number; len: number } | null = null;
      for (let i = 0; i < path.length - 1; i++) {
        const [x0, y0] = distort(toGroundPoint(path[i], vp));
        const [x1, y1] = distort(toGroundPoint(path[i + 1], vp));
        const mx = (x0 + x1) / 2;
        const my = (y0 + y1) / 2;
        if (mx < 40 || mx > vp.width - 40 || my < 40 || my > vp.height - 40) continue;
        const len = Math.hypot(x1 - x0, y1 - y0);
        if (!best || len > best.len) {
          let angle = Math.atan2(y1 - y0, x1 - x0);
          if (angle > Math.PI / 2) angle -= Math.PI;
          if (angle < -Math.PI / 2) angle += Math.PI;
          best = { mx, my, angle, len };
        }
      }
      if (!best || best.len < 42) continue;
      labeled.add(name);
      ctx.save();
      ctx.translate(best.mx, best.my);
      ctx.rotate(best.angle);
      ctx.fillText(name, 0, 0);
      ctx.restore();
    }
    ctx.restore();
  }

  private renderDistortedMapLayer(vp: Viewport, elapsedMs: number, isSettling: boolean): void {
    const impactPt = this.getImpactPoint(vp);
    const rippleAgeSec =
      elapsedMs >= DROP_HIT_MS && elapsedMs <= RIPPLE_END_MS && !this.reducedMotion && !isSettling
        ? (elapsedMs - DROP_HIT_MS) / 1000
        : 0;

    if (this.glCtx) {
      const { gl, program, texture, uResolution, uImpact, uRippleAge, uRippleActive } = this.glCtx;
      if (this.baseMapDirty || isSettling) {
        this.renderOffscreenBaseMap(this.offscreenMapCtx, vp, null, 0);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.offscreenMapCanvas);
        this.baseMapDirty = false;
      }

      gl.useProgram(program);
      gl.uniform2f(uResolution, this.cssWidth, this.cssHeight);
      gl.uniform2f(uImpact, impactPt[0] / Math.max(1, this.cssWidth), impactPt[1] / Math.max(1, this.cssHeight));
      gl.uniform1f(uRippleAge, rippleAgeSec);
      gl.uniform1f(uRippleActive, rippleAgeSec > 0 ? 1.0 : 0.0);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    } else if (this.fallback2dCtx) {
      this.renderOffscreenBaseMap(
        this.fallback2dCtx,
        vp,
        rippleAgeSec > 0 ? impactPt : null,
        rippleAgeSec,
      );
    }
  }

  private getTankFillAtTime(roofId: 'A' | 'B', elapsedMs: number): {
    readonly fillRatio: number;
    readonly freedStartRatio: number;
    readonly reusingNow: boolean;
    readonly refillingNow: boolean;
  } {
    const step0 = this.simulation.steps[0].sites[roofId];
    const step1 = this.simulation.steps[1].sites[roofId];
    const step2 = this.simulation.steps[2].sites[roofId];
    const cap = Math.max(1, step0.capacityM3);

    const f1 = step0.endStoredM3 / cap;
    const fDry = step1.endStoredM3 / cap;
    const f2 = step2.endStoredM3 / cap;

    if (elapsedMs < 1150) {
      return { fillRatio: 0, freedStartRatio: 0, reusingNow: false, refillingNow: false };
    }
    if (elapsedMs < 2750) {
      const p = easeOutCubic((elapsedMs - 1150) / 1600);
      return { fillRatio: lerp(0, f1, p), freedStartRatio: 0, reusingNow: false, refillingNow: false };
    }
    if (elapsedMs < 4200) {
      const p = easeInOutCubic((elapsedMs - 2750) / 1450);
      return {
        fillRatio: lerp(f1, fDry, p),
        freedStartRatio: f1,
        reusingNow: true,
        refillingNow: false,
      };
    }
    const p = easeOutCubic((elapsedMs - 4200) / 1650);
    return {
      fillRatio: lerp(fDry, f2, p),
      freedStartRatio: f1,
      reusingNow: false,
      refillingNow: p < 0.96,
    };
  }

  private renderFrame(elapsedMs: number, nowMs: number): void {
    const baseVp = computeIntroViewport(this.dataset, this.cssWidth, this.cssHeight);
    let activeVp = baseVp;
    let settleProgress = 0;

    if (this.isEntering && this.settleTargetVp) {
      settleProgress = easeInOutCubic((nowMs - this.settleStartMs) / SETTLE_DURATION_MS);
      activeVp = {
        scale: lerp(baseVp.scale, this.settleTargetVp.scale, settleProgress),
        centerX: lerp(baseVp.centerX, this.settleTargetVp.centerX, settleProgress),
        centerY: lerp(baseVp.centerY, this.settleTargetVp.centerY, settleProgress),
        worldMidX: baseVp.worldMidX,
        worldMidY: baseVp.worldMidY,
        width: this.cssWidth,
        height: this.cssHeight,
      };
      this.rebuildRoutes(activeVp);
      this.containerEl.style.opacity = String(1 - clamp01((settleProgress - 0.35) / 0.65));
    }

    this.renderDistortedMapLayer(activeVp, elapsedMs, this.isEntering);
    this.renderFxLayer(activeVp, elapsedMs, nowMs, settleProgress);
    this.syncUiToTimeline(elapsedMs);
  }

  private renderFxLayer(
    vp: Viewport,
    elapsedMs: number,
    nowMs: number,
    settleProgress: number,
  ): void {
    const ctx = this.fxCtx;
    ctx.clearRect(0, 0, this.cssWidth, this.cssHeight);

    const impactPt = this.getImpactPoint(vp);
    const bd = this.dataset.blockDrainage;
    const southDrain = toGroundPoint(bd.southBasinCenterMeters, vp);
    const northOutlet = toGroundPoint(bd.northOutletCenterMeters, vp);

    // 1. Falling drop & initial impact ring (0 - 1.3s)
    if (!this.reducedMotion && elapsedMs < DROP_HIT_MS) {
      const p = clamp01(elapsedMs / DROP_HIT_MS);
      const dropY = lerp(impactPt[1] - 130, impactPt[1], p * p);
      ctx.save();
      const grad = ctx.createLinearGradient(impactPt[0], dropY - 34, impactPt[0], dropY);
      grad.addColorStop(0, 'rgba(94, 234, 212, 0)');
      grad.addColorStop(1, 'rgba(153, 246, 228, 0.95)');
      ctx.strokeStyle = grad;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(impactPt[0], dropY - 34);
      ctx.lineTo(impactPt[0], dropY);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(impactPt[0], dropY, 4.2, 0, Math.PI * 2);
      ctx.fillStyle = '#ccfbf1';
      ctx.shadowColor = '#2dd4bf';
      ctx.shadowBlur = 12;
      ctx.fill();
      ctx.restore();
    }

    if (!this.reducedMotion && elapsedMs >= DROP_HIT_MS && elapsedMs <= RIPPLE_END_MS) {
      const age = (elapsedMs - DROP_HIT_MS) / 1000;
      const radius = age * 280;
      const alpha = Math.max(0, (1 - age / 1.33) * 0.52);
      ctx.save();
      ctx.strokeStyle = `rgba(94, 234, 212, ${alpha.toFixed(3)})`;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.ellipse(impactPt[0], impactPt[1], radius, radius * PITCH_Y, 0, 0, Math.PI * 2);
      ctx.stroke();

      if (age > 0.14) {
        const r2 = (age - 0.14) * 210;
        ctx.strokeStyle = `rgba(125, 211, 252, ${(alpha * 0.65).toFixed(3)})`;
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.ellipse(impactPt[0], impactPt[1], r2, r2 * PITCH_Y, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 2. Subtle rain streaks during Storm 1 (0.9s - 2.65s) and Storm 2 (4.2s - 5.95s)
    const storm1Rain =
      elapsedMs >= 900 && elapsedMs <= 2750
        ? Math.sin(clamp01((elapsedMs - 900) / 1850) * Math.PI)
        : 0;
    const storm2Rain =
      elapsedMs >= 4200 && elapsedMs <= 6000
        ? Math.sin(clamp01((elapsedMs - 4200) / 1800) * Math.PI * 0.85)
        : 0;
    const rainStrength = this.reducedMotion || this.isEntering ? 0 : Math.max(storm1Rain, storm2Rain);
    if (rainStrength > 0.03) {
      const fallOffset = (nowMs * 0.085) % 36;
      ctx.save();
      ctx.globalAlpha = rainStrength * 0.24;
      ctx.strokeStyle = '#7dd3fc';
      ctx.lineWidth = 1;
      for (let x = -36; x < this.cssWidth + 36; x += 34) {
        for (let y = -36; y < this.cssHeight + 36; y += 36) {
          ctx.beginPath();
          ctx.moveTo(x, y + fallOffset);
          ctx.lineTo(x - 4, y + 12 + fallOffset);
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    // 3. Modeled runoff paths (subtle glowing vector guides once droplets morph)
    const pathAlpha = this.reducedMotion ? 0.72 : clamp01((elapsedMs - 950) / 700) * 0.72;
    if (pathAlpha > 0.02) {
      ctx.save();
      for (const route of this.routes) {
        if (route.phase === 'dry') {
          const dryGlow =
            elapsedMs >= 2750 && elapsedMs <= 4300
              ? Math.sin(clamp01((elapsedMs - 2750) / 1550) * Math.PI)
              : 0;
          if (dryGlow <= 0.04) continue;
          ctx.globalAlpha = dryGlow * 0.78;
        } else {
          ctx.globalAlpha = pathAlpha * (route.kind === 'teal' ? 0.78 : 0.62);
        }

        ctx.strokeStyle =
          route.kind === 'amber' ? 'rgba(245, 158, 11, 0.72)' : 'rgba(45, 212, 191, 0.82)';
        ctx.lineWidth = route.kind === 'teal' ? 2.1 : 1.7;
        ctx.setLineDash(route.kind === 'reuse' ? [3, 4] : route.id === 'drain-outlet' ? [] : [5, 4]);
        ctx.beginPath();
        ctx.moveTo(route.p0[0], route.p0[1]);
        ctx.lineTo(route.p1[0], route.p1[1]);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 4. Possible layout highlight (Roof A + Roof B) from 4.55s onward
    const highlightAlpha = this.reducedMotion
      ? 1
      : clamp01((elapsedMs - 4550) / 700) * (1 - settleProgress * 0.4);
    const roofWarmAlpha = clamp01((elapsedMs - 1100) / 600);
    for (const roofId of ROOF_ORDER) {
      const fp = this.dataset.footprints[roofId];
      const hasTank = roofId === 'A' || roofId === 'B';
      const [rx, ry] = toRoofPoint(fp.centroidMeters, fp.schematicHeightM, vp);

      for (const ring of fp.ringsMeters) {
        const roofPts = ring.map((p) => toRoofPoint(p, fp.schematicHeightM, vp));
        ctx.save();
        ctx.beginPath();
        roofPts.forEach(([x, y], idx) => (idx === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
        ctx.closePath();

        if (hasTank && roofWarmAlpha > 0.02) {
          ctx.fillStyle = `rgba(20, 184, 166, ${(0.18 + highlightAlpha * 0.18) * roofWarmAlpha})`;
          ctx.fill();
          ctx.strokeStyle = `rgba(94, 234, 212, ${(0.55 + highlightAlpha * 0.45) * roofWarmAlpha})`;
          ctx.lineWidth = 1.6 + highlightAlpha * 1.4;
          if (highlightAlpha > 0.2 && !this.reducedMotion) {
            ctx.shadowColor = 'rgba(45, 212, 191, 0.55)';
            ctx.shadowBlur = 12 * highlightAlpha;
          }
          ctx.stroke();
        } else if (!hasTank && roofWarmAlpha > 0.02) {
          ctx.fillStyle = `rgba(245, 158, 11, ${0.11 * roofWarmAlpha})`;
          ctx.fill();
          ctx.strokeStyle = `rgba(251, 191, 36, ${0.46 * roofWarmAlpha})`;
          ctx.lineWidth = 1.25;
          ctx.stroke();
        }
        ctx.restore();
      }

      // Roof badge (A, B, C, D)
      if (roofWarmAlpha > 0.05) {
        ctx.save();
        ctx.globalAlpha = roofWarmAlpha;
        ctx.beginPath();
        ctx.arc(rx, ry, 11.5, 0, Math.PI * 2);
        ctx.fillStyle = hasTank ? '#0f766e' : '#0f172a';
        ctx.fill();
        ctx.strokeStyle = hasTank ? '#5eead4' : '#f59e0b';
        ctx.lineWidth = 1.4;
        ctx.stroke();
        ctx.fillStyle = '#f8fafc';
        ctx.font = '700 11px var(--sans), system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(roofId, rx, ry + 0.5);
        ctx.restore();
      }
    }

    // 5. Particles: drop burst -> morph onto modeled Oakville runoff paths -> settle into simulator
    if (!this.reducedMotion && elapsedMs >= DROP_HIT_MS) {
      this.renderParticles(ctx, vp, impactPt, elapsedMs, nowMs, settleProgress);
    }

    // 6. Drainage & outlet nodes
    const drainAlpha = clamp01((elapsedMs - 900) / 600);
    if (drainAlpha > 0.02 || this.reducedMotion) {
      const a = this.reducedMotion ? 1 : drainAlpha;
      const drainPulse =
        !this.reducedMotion && elapsedMs > 1200 ? 0.5 + 0.5 * Math.sin(nowMs * 0.005) : 0.4;
      this.drawDrainMarker(ctx, southDrain, 'Modeled drain', a, drainPulse, true);
      this.drawDrainMarker(ctx, northOutlet, 'Outlet', a * 0.9, drainPulse * 0.6, false);
    }

    // 7. Teal tank gauges on Roof A & Roof B (showing Storm 1 fill -> Reuse drop -> Storm 2 refill)
    const tankAppear = this.reducedMotion ? 1 : clamp01((elapsedMs - 1100) / 450);
    if (tankAppear > 0.02) {
      this.drawTankCard(ctx, vp, 'A', '20k L', elapsedMs, tankAppear, highlightAlpha);
      this.drawTankCard(ctx, vp, 'B', '40k L', elapsedMs, tankAppear, highlightAlpha);
    }

    // 8. Subtle possible-layout callout pill at 4.55s+
    if (highlightAlpha > 0.05) {
      const fpB = this.dataset.footprints.B;
      const [bx, by] = toRoofPoint(fpB.centroidMeters, fpB.schematicHeightM, vp);
      const label = 'Possible layout · $74k of $130k budget';
      ctx.save();
      ctx.globalAlpha = highlightAlpha;
      ctx.font = '700 11px var(--sans), system-ui, sans-serif';
      const tw = ctx.measureText(label).width + 18;
      const px = Math.max(12, Math.min(this.cssWidth - tw - 12, bx - tw / 2));
      const py = Math.min(this.cssHeight - 36, by + 30);
      drawRoundedRect(ctx, px, py, tw, 24, 12);
      ctx.fillStyle = 'rgba(13, 148, 136, 0.24)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(94, 234, 212, 0.85)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.fillStyle = '#ccfbf1';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, px + tw / 2, py + 12.5);
      ctx.restore();
    }
  }

  private renderParticles(
    ctx: CanvasRenderingContext2D,
    vp: Viewport,
    impactPt: Point2D,
    elapsedMs: number,
    nowMs: number,
    settleProgress: number,
  ): void {
    const burstSec = (elapsedMs - DROP_HIT_MS) / 1000;
    const morphT = easeInOutCubic((elapsedMs - 850) / 600);
    const isDryGap = elapsedMs >= 2750 && elapsedMs < 4200;
    const isPost6s = elapsedMs >= DURATION_MS;

    const dt = Math.min(0.05, Math.max(0.001, (nowMs - this.lastFrameMs) / 1000));
    this.lastFrameMs = nowMs;
    ctx.save();

    for (const p of this.particles) {
      // Advance flow coordinate smoothly along modeled route
      const route = this.routes[p.routeIndex];
      const flowMul = isDryGap ? (p.kind === 'teal' ? 0.15 : 0.28) : isPost6s ? 0.55 : 1.0;
      p.t = (p.t + p.speed * flowMul * dt) % 1;

      const burstX = impactPt[0] + p.burstVx * burstSec * Math.exp(-burstSec * 0.95);
      const burstY = impactPt[1] + p.burstVy * burstSec * Math.exp(-burstSec * 0.95);

      const routeX = lerp(route.p0[0], route.p1[0], p.t);
      const routeY = lerp(route.p0[1], route.p1[1], p.t);

      // Slight organic perpendicular drift when flowing
      const dx = route.p1[0] - route.p0[0];
      const dy = route.p1[1] - route.p0[1];
      const len = Math.max(1, Math.hypot(dx, dy));
      const perpX = (-dy / len) * Math.sin(p.seed * 1.7 + nowMs * 0.004) * 3.2 * (1 - settleProgress);
      const perpY = (dx / len) * Math.sin(p.seed * 1.7 + nowMs * 0.004) * 3.2 * (1 - settleProgress);

      let px = lerp(burstX, routeX + perpX, morphT);
      let py = lerp(burstY, routeY + perpY, morphT);

      // If settling into the simulator Oakville map, pull particles cleanly into roof/drain anchors
      if (this.isEntering) {
        const targetAnchor = p.kind === 'teal'
          ? toRoofPoint(
              this.dataset.footprints[p.seed % 2 === 0 ? 'B' : 'C'].centroidMeters,
              this.dataset.footprints[p.seed % 2 === 0 ? 'B' : 'C'].schematicHeightM,
              vp,
            )
          : route.p1;
        px = lerp(px, targetAnchor[0], settleProgress);
        py = lerp(py, targetAnchor[1], settleProgress);
      }

      p.x = px;
      p.y = py;

      const isTeal = p.kind === 'teal';
      const color = morphT < 0.35
        ? 'rgba(153, 246, 228, 0.9)'
        : isTeal
          ? 'rgba(45, 212, 191, 0.94)'
          : 'rgba(245, 158, 11, 0.92)';

      const alphaScale = isDryGap && !isTeal ? 0.36 : 1 - settleProgress * 0.45;
      ctx.globalAlpha = p.alpha * alphaScale;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(px, py, p.size, 0, Math.PI * 2);
      ctx.fill();
    }

    // Extra reuse drawdown particles during dry gap (2.75s - 4.2s)
    if (isDryGap && !this.isEntering) {
      const dryAlpha = Math.sin(clamp01((elapsedMs - 2750) / 1450) * Math.PI);
      for (const rIdx of [2, 3]) {
        const route = this.routes[rIdx];
        for (let k = 0; k < 5; k++) {
          const u = ((nowMs * 0.0009) + k / 5) % 1;
          const x = lerp(route.p0[0], route.p1[0], u);
          const y = lerp(route.p0[1], route.p1[1], u);
          ctx.globalAlpha = dryAlpha * 0.9;
          ctx.fillStyle = '#5eead4';
          ctx.beginPath();
          ctx.arc(x, y, 2.7, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    ctx.restore();
  }

  private drawDrainMarker(
    ctx: CanvasRenderingContext2D,
    pt: Point2D,
    label: string,
    alpha: number,
    pulse: number,
    primary: boolean,
  ): void {
    ctx.save();
    ctx.globalAlpha = alpha;
    if (primary) {
      ctx.beginPath();
      ctx.arc(pt[0], pt[1], 11 + pulse * 6, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(245, 158, 11, ${(0.18 + pulse * 0.14).toFixed(3)})`;
      ctx.fill();
    }

    ctx.beginPath();
    ctx.arc(pt[0], pt[1], primary ? 7 : 5.5, 0, Math.PI * 2);
    ctx.fillStyle = '#0b192c';
    ctx.fill();
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = primary ? 2 : 1.5;
    ctx.stroke();

    ctx.font = '700 10px var(--sans), system-ui, sans-serif';
    const lw = ctx.measureText(label).width + 12;
    const lx = Math.max(8, Math.min(this.cssWidth - lw - 8, pt[0] - lw / 2));
    const ly = primary ? pt[1] + 13 : pt[1] - 26;
    drawRoundedRect(ctx, lx, ly, lw, 18, 4);
    ctx.fillStyle = 'rgba(7, 17, 30, 0.88)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(245, 158, 11, 0.55)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#fde68a';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, lx + lw / 2, ly + 9.5);
    ctx.restore();
  }

  private drawTankCard(
    ctx: CanvasRenderingContext2D,
    vp: Viewport,
    roofId: 'A' | 'B',
    capLabel: string,
    elapsedMs: number,
    alpha: number,
    highlightAlpha: number,
  ): void {
    const fp = this.dataset.footprints[roofId];
    const [rx, ry] = toRoofPoint(fp.centroidMeters, fp.schematicHeightM, vp);
    const { fillRatio, freedStartRatio, reusingNow, refillingNow } = this.getTankFillAtTime(
      roofId,
      elapsedMs,
    );

    const cx = rx + (roofId === 'B' ? 18 : -6);
    const cy = ry - 40;
    const w = 58;
    const h = 42;
    const x = cx - w / 2;
    const y = cy - h / 2;

    ctx.save();
    ctx.globalAlpha = alpha;
    drawRoundedRect(ctx, x, y, w, h, 4);
    ctx.fillStyle = 'rgba(7, 19, 34, 0.92)';
    ctx.fill();
    ctx.strokeStyle =
      highlightAlpha > 0.25 ? '#5eead4' : reusingNow ? '#2dd4bf' : 'rgba(94, 234, 212, 0.65)';
    ctx.lineWidth = highlightAlpha > 0.25 ? 1.7 : 1.2;
    ctx.stroke();

    // Tank cylinder bar
    const barW = 16;
    const barH = 22;
    const bx = x + 8;
    const by = y + 7;
    drawRoundedRect(ctx, bx, by, barW, barH, 2);
    ctx.fillStyle = 'rgba(15, 39, 64, 0.95)';
    ctx.fill();

    // Freed capacity band (shows space emptied by water reuse!)
    if (freedStartRatio > fillRatio + 0.02) {
      const topY = by + 1 + (barH - 2) * (1 - freedStartRatio);
      const curY = by + 1 + (barH - 2) * (1 - fillRatio);
      ctx.fillStyle = 'rgba(45, 212, 191, 0.22)';
      ctx.fillRect(bx + 1, topY, barW - 2, Math.max(0, curY - topY));
    }

    if (fillRatio > 0.01) {
      const fh = (barH - 2) * clamp01(fillRatio);
      ctx.fillStyle = refillingNow ? '#2dd4bf' : '#14b8a6';
      ctx.fillRect(bx + 1, by + 1 + (barH - 2 - fh), barW - 2, fh);
    }

    drawRoundedRect(ctx, bx, by, barW, barH, 2);
    ctx.strokeStyle = '#5eead4';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = '#e2f8f5';
    ctx.font = '700 9px var(--mono), ui-monospace, monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(capLabel, bx + barW + 5, by + 7);
    ctx.fillStyle = reusingNow ? '#5eead4' : '#94a3b8';
    ctx.font = '700 8.5px var(--mono), ui-monospace, monospace';
    ctx.fillText(`${Math.round(fillRatio * 100)}%`, bx + barW + 5, by + 18);

    // Reuse badge on Roof B during dry gap & Storm 2
    if (roofId === 'B' && (reusingNow || elapsedMs >= 3200)) {
      const reuseVol = formatLitres(this.simulation.steps[1].sites.B.reusedNowM3, true);
      const badge = reusingNow ? `${reuseVol} reused` : `${reuseVol} freed`;
      ctx.font = '700 9.5px var(--sans), system-ui, sans-serif';
      const bw = ctx.measureText(badge).width + 12;
      const bxp = Math.max(8, x - bw - 8);
      const byp = cy - 9;
      drawRoundedRect(ctx, bxp, byp, bw, 18, 4);
      ctx.fillStyle = 'rgba(13, 148, 136, 0.9)';
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(badge, bxp + bw / 2, byp + 9.5);
    }

    ctx.restore();
  }

  private setActiveCaption(index: number, progress: number): void {
    this.progressFillEl.style.width = `${Math.round(clamp01(progress) * 100)}%`;
    if (index === this.activeCaptionIndex && this.captionEls[index]?.classList.contains('is-active')) {
      return;
    }
    this.activeCaptionIndex = index;
    this.captionEls.forEach((el, i) => {
      el.classList.toggle('is-active', i === index);
      el.classList.toggle('is-done', i < index);
    });
  }

  private syncUiToTimeline(elapsedMs: number): void {
    const progress = clamp01(elapsedMs / DURATION_MS);
    const captionIdx = elapsedMs < 2750 ? 0 : elapsedMs < 4550 ? 1 : 2;
    this.setActiveCaption(captionIdx, progress);
    if (elapsedMs >= DURATION_MS && !this.reducedMotion && this.replayBtn.hidden) {
      this.replayBtn.hidden = false;
    }
  }

  private tick = (now: number): void => {
    if (this.disposed) return;
    const elapsedMs = now - this.startTime;

    if (this.isEntering) {
      const settleElapsed = now - this.settleStartMs;
      this.renderFrame(Math.max(elapsedMs, DURATION_MS), now);
      if (settleElapsed >= SETTLE_DURATION_MS) {
        this.finishIntoSimulator(false);
        return;
      }
    } else {
      this.renderFrame(elapsedMs, now);
    }

    this.rafId = requestAnimationFrame(this.tick);
  };

  private replayIntro(): void {
    if (this.reducedMotion || this.isEntering) return;
    this.replayBtn.hidden = true;
    this.startTime = performance.now();
    this.initParticles();
    this.baseMapDirty = true;
  }

  private handleLaunchClick(): void {
    if (this.isEntering || this.disposed) return;
    const elapsedMs = this.reducedMotion ? DURATION_MS : performance.now() - this.startTime;

    // Open straight away if the visitor clicks before the 6-second animation finishes
    if (this.reducedMotion || elapsedMs < DURATION_MS) {
      this.finishIntoSimulator(true);
      return;
    }

    // After animation finishes: settle particles into the simulator's Oakville map, then crossfade
    this.callbacks.onPrepareSimulator();
    const targetRect = this.callbacks.getSimulatorMapRect();
    if (!targetRect || targetRect.width <= 0 || targetRect.height <= 0) {
      this.finishIntoSimulator(true);
      return;
    }

    this.isEntering = true;
    this.settleStartMs = performance.now();
    this.settleTargetVp = computeTargetSimulatorViewport(this.dataset, targetRect);
    this.launchBtn.disabled = true;
  }

  private finishIntoSimulator(immediate: boolean): void {
    if (this.disposed) return;
    if (immediate) {
      this.callbacks.onPrepareSimulator();
    }
    this.callbacks.onEnterSimulator({ immediate });
    this.dispose();
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.containerEl.remove();
  }
}
