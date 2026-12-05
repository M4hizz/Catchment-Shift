import { loadFootprintGeometry, type FootprintGeometryDataset } from '../data/geometryLoader';
import { SCENARIO_DEFAULTS, SCENARIO_ROOFS, type RoofId } from '../data/scenario';
import {
  analyzeShareThreshold,
  clampRainfall,
  clampShare,
  computeExclusionLoss,
  evaluateComparison,
  formatLayoutLabel,
  isSameLayout,
  type ComparisonResult,
  type RoofAssumption,
  type RoofEvaluation,
  type TankAssignment,
  type ThresholdInsight,
} from '../model/catchment';
import { FootprintMapCanvas, type TankMoveTransition } from './mapRenderer';

interface AppState {
  finalRainfallMm: number;
  playbackRainfallMm: number;
  sharesByRoof: Record<RoofId, number>;
  availableByRoof: Record<RoofId, boolean>;
  selectedRoofId: RoofId;
  hoveredRoofId: RoofId | null;
  isOptimizedRevealed: boolean;
  isPlayingStorm: boolean;
  hasPlayedOnce: boolean;
  tankMoveTransition: TankMoveTransition | null;
}

const STORM_ANIMATION_MS = 1750;
const TANK_MOVE_OPTIMIZE_MS = 650;
const TANK_MOVE_EDIT_MS = 420;
const ROOF_ORDER: readonly RoofId[] = ['A', 'B', 'C', 'D'];

function formatM3(value: number, decimals = 1): string {
  return `${value.toFixed(decimals)} m³`;
}

function createInitialShares(): Record<RoofId, number> {
  const shares = {} as Record<RoofId, number>;
  for (const roof of SCENARIO_ROOFS) {
    shares[roof.id] = roof.defaultConnectableShare;
  }
  return shares;
}

function createInitialAvailability(): Record<RoofId, boolean> {
  return { A: true, B: true, C: true, D: true };
}

function buildRoofAssumptions(
  sharesByRoof: Record<RoofId, number>,
  availableByRoof: Record<RoofId, boolean>,
): RoofAssumption[] {
  return SCENARIO_ROOFS.map((roof) => ({
    id: roof.id,
    objectId: roof.objectId,
    areaM2: roof.areaM2,
    connectableShare: sharesByRoof[roof.id],
    available: availableByRoof[roof.id],
  }));
}

function formatUnusedCapacity(unusedM3: number, capacityM3: number): { text: string; isFull: boolean } {
  if (capacityM3 > 0 && unusedM3 <= 0.05) {
    return { text: 'All three tanks full', isFull: true };
  }
  return { text: `${unusedM3.toFixed(1)} m³ unused`, isFull: false };
}

export class CatchmentShiftApp {
  private readonly root: HTMLElement;
  private readonly geometry: FootprintGeometryDataset;
  private state: AppState;

  private baselineCanvas!: FootprintMapCanvas;
  private optimizedCanvas!: FootprintMapCanvas;
  private stormRafId: number | null = null;
  private moveRafId: number | null = null;
  private ambientRafId: number | null = null;

  private runStormBtn!: HTMLButtonElement;
  private optimizeBtn!: HTMLButtonElement;
  private resetBtn!: HTMLButtonElement;
  private rainSlider!: HTMLInputElement;
  private rainReadoutEl!: HTMLElement;
  private preset10Btn!: HTMLButtonElement;
  private preset30Btn!: HTMLButtonElement;
  private stormStatusEl!: HTMLElement;
  private deltaReadoutEl!: HTMLElement;

  private baselineAssignmentEl!: HTMLElement;
  private baselineCapturedEl!: HTMLElement;
  private baselineUnusedEl!: HTMLElement;
  private baselineNoticeEl!: HTMLElement;
  private baselineNoticeTextEl!: HTMLElement;

  private optimizedAssignmentEl!: HTMLElement;
  private optimizedCapturedEl!: HTMLElement;
  private optimizedUnusedEl!: HTMLElement;
  private optimizedPromptEl!: HTMLElement;
  private optimizedNoticeEl!: HTMLElement;
  private optimizedNoticeTextEl!: HTMLElement;

  private roofTabs: Record<RoofId, HTMLButtonElement> = {} as Record<RoofId, HTMLButtonElement>;
  private inspectorTitleEl!: HTMLElement;
  private inspectorMetaEl!: HTMLElement;
  private exclusionNoteEl!: HTMLElement;
  private availableCheckbox!: HTMLInputElement;
  private shareSlider!: HTMLInputElement;
  private sharePctEl!: HTMLElement;
  private flowBoxEl!: HTMLElement;
  private verifyBoxEl!: HTMLElement;

  constructor(root: HTMLElement) {
    this.root = root;
    this.geometry = loadFootprintGeometry(SCENARIO_ROOFS);
    this.state = {
      finalRainfallMm: SCENARIO_DEFAULTS.rainfallMm,
      playbackRainfallMm: 0,
      sharesByRoof: createInitialShares(),
      availableByRoof: createInitialAvailability(),
      selectedRoofId: 'C',
      hoveredRoofId: null,
      isOptimizedRevealed: false,
      isPlayingStorm: false,
      hasPlayedOnce: false,
      tankMoveTransition: null,
    };

    this.renderShell();
    this.bindEvents();
    this.setupCanvases();
    this.updateUI();
  }

  private renderShell(): void {
    const schematicTag =
      this.geometry.mode === 'schematic'
        ? `<span class="schematic-tag">Schematic view</span>`
        : '';

    this.root.innerHTML = `
      <div class="shell">
        <header class="app-header">
          <div class="brand-block">
            <h1>Catchment Shift</h1>
            <p class="brand-subtitle">Same storm, same three 40 m³ tanks, different roof placement.</p>
          </div>
          <div class="meta-block">
            ${schematicTag}
            <span>Real Brampton footprints (area proxy) · Editable storm &amp; drainage assumptions</span>
            <a href="${SCENARIO_DEFAULTS.dataSourceUrl}" target="_blank" rel="noreferrer noopener">
              City of Brampton GIS data
            </a>
          </div>
        </header>

        <section class="toolbar" aria-label="Storm and placement controls">
          <div class="toolbar-actions">
            <button type="button" id="btn-run-storm" class="btn btn--primary">Run storm</button>
            <button type="button" id="btn-optimize" class="btn btn--optimize">Optimize placement</button>
            <button type="button" id="btn-reset" class="btn">Reset</button>
          </div>

          <div class="toolbar-rain">
            <label for="rain-slider">Rainfall</label>
            <input
              id="rain-slider"
              type="range"
              min="${SCENARIO_DEFAULTS.minRainfallMm}"
              max="${SCENARIO_DEFAULTS.maxRainfallMm}"
              step="1"
              value="${this.state.finalRainfallMm}"
            />
            <span id="rain-readout" class="rain-readout"></span>
            <button type="button" id="btn-preset-10" class="btn btn--preset">10 mm</button>
            <button type="button" id="btn-preset-30" class="btn btn--preset">30 mm</button>
          </div>

          <div class="toolbar-summary" aria-live="polite">
            <span id="storm-status" class="storm-status-text"></span>
            <span id="delta-readout" class="delta-readout"></span>
            <div class="legend-inline" aria-label="Map legend">
              <span class="legend-item"><span class="swatch swatch--blue"></span>Captured</span>
              <span class="legend-item"><span class="swatch swatch--amber"></span>Bypass / overflow</span>
            </div>
          </div>
        </section>

        <main class="cards-grid">
          <article class="plan-card" aria-label="Biggest roofs first plan">
            <div class="plan-card-header">
              <div class="plan-title-group">
                <h2>Biggest roofs first</h2>
                <span id="baseline-assignment" class="plan-assignment"></span>
              </div>
              <div class="plan-totals">
                <span id="baseline-captured" class="capture-total"></span>
                <span id="baseline-unused" class="unused-total"></span>
              </div>
            </div>
            <div class="map-frame">
              <canvas id="canvas-baseline" class="map-canvas" tabindex="0" aria-label="Biggest roofs first rooftop map"></canvas>
              <div id="baseline-notice" class="map-notice-banner" hidden>
                <strong>Placement paused</strong>
                <p id="baseline-notice-text"></p>
              </div>
            </div>
          </article>

          <article class="plan-card" aria-label="Optimized placement plan">
            <div class="plan-card-header">
              <div class="plan-title-group">
                <h2>Optimized placement</h2>
                <span id="optimized-assignment" class="plan-assignment"></span>
              </div>
              <div class="plan-totals">
                <span id="optimized-captured" class="capture-total"></span>
                <span id="optimized-unused" class="unused-total"></span>
              </div>
            </div>
            <div class="map-frame">
              <canvas id="canvas-optimized" class="map-canvas" tabindex="0" aria-label="Optimized placement rooftop map"></canvas>
              <div id="optimized-prompt" class="map-prompt-bar">
                <span>Click <strong>Optimize placement</strong> to move the three tanks and replay both maps.</span>
              </div>
              <div id="optimized-notice" class="map-notice-banner" hidden>
                <strong>Placement paused</strong>
                <p id="optimized-notice-text"></p>
              </div>
            </div>
          </article>
        </main>

        <section class="inspector-panel" aria-label="Roof inspector">
          <div class="inspector-top">
            <div class="inspector-selector">
              <h3 id="inspector-title">Roof C</h3>
              <div class="roof-tabs" role="tablist" aria-label="Select roof A through D">
                <button type="button" class="roof-tab" data-roof="A">Roof A</button>
                <button type="button" class="roof-tab" data-roof="B">Roof B</button>
                <button type="button" class="roof-tab" data-roof="C">Roof C</button>
                <button type="button" class="roof-tab" data-roof="D">Roof D</button>
              </div>
              <span id="exclusion-note" class="exclusion-note" hidden></span>
            </div>
            <div id="inspector-meta" class="inspector-meta"></div>
          </div>

          <div class="inspector-columns">
            <div class="inspector-box">
              <label class="availability-toggle">
                <input id="toggle-available" type="checkbox" />
                <span>Available for installation</span>
              </label>
              <div class="share-row">
                <label for="share-slider">Connectable share</label>
                <input id="share-slider" type="range" min="0" max="100" step="1" />
                <span id="share-pct" class="share-pct"></span>
              </div>
              <p class="plain-help">
                Assumed share of this roof whose runoff can reach installed tanks (separate from site eligibility).
              </p>
            </div>

            <div id="inspector-flow-box" class="inspector-box"></div>
            <div id="inspector-verify-box" class="inspector-box"></div>
          </div>
        </section>
      </div>
    `;

    this.runStormBtn = this.root.querySelector('#btn-run-storm')!;
    this.optimizeBtn = this.root.querySelector('#btn-optimize')!;
    this.resetBtn = this.root.querySelector('#btn-reset')!;
    this.rainSlider = this.root.querySelector('#rain-slider')!;
    this.rainReadoutEl = this.root.querySelector('#rain-readout')!;
    this.preset10Btn = this.root.querySelector('#btn-preset-10')!;
    this.preset30Btn = this.root.querySelector('#btn-preset-30')!;
    this.stormStatusEl = this.root.querySelector('#storm-status')!;
    this.deltaReadoutEl = this.root.querySelector('#delta-readout')!;

    this.baselineAssignmentEl = this.root.querySelector('#baseline-assignment')!;
    this.baselineCapturedEl = this.root.querySelector('#baseline-captured')!;
    this.baselineUnusedEl = this.root.querySelector('#baseline-unused')!;
    this.baselineNoticeEl = this.root.querySelector('#baseline-notice')!;
    this.baselineNoticeTextEl = this.root.querySelector('#baseline-notice-text')!;

    this.optimizedAssignmentEl = this.root.querySelector('#optimized-assignment')!;
    this.optimizedCapturedEl = this.root.querySelector('#optimized-captured')!;
    this.optimizedUnusedEl = this.root.querySelector('#optimized-unused')!;
    this.optimizedPromptEl = this.root.querySelector('#optimized-prompt')!;
    this.optimizedNoticeEl = this.root.querySelector('#optimized-notice')!;
    this.optimizedNoticeTextEl = this.root.querySelector('#optimized-notice-text')!;

    this.inspectorTitleEl = this.root.querySelector('#inspector-title')!;
    this.inspectorMetaEl = this.root.querySelector('#inspector-meta')!;
    this.exclusionNoteEl = this.root.querySelector('#exclusion-note')!;
    this.availableCheckbox = this.root.querySelector('#toggle-available')!;
    this.shareSlider = this.root.querySelector('#share-slider')!;
    this.sharePctEl = this.root.querySelector('#share-pct')!;
    this.flowBoxEl = this.root.querySelector('#inspector-flow-box')!;
    this.verifyBoxEl = this.root.querySelector('#inspector-verify-box')!;

    for (const roof of SCENARIO_ROOFS) {
      this.roofTabs[roof.id] = this.root.querySelector(`.roof-tab[data-roof="${roof.id}"]`)!;
    }
  }

  private setupCanvases(): void {
    const baselineEl = this.root.querySelector<HTMLCanvasElement>('#canvas-baseline')!;
    const optimizedEl = this.root.querySelector<HTMLCanvasElement>('#canvas-optimized')!;

    this.baselineCanvas = new FootprintMapCanvas(baselineEl, this.geometry);
    this.optimizedCanvas = new FootprintMapCanvas(optimizedEl, this.geometry);

    const resizeObserver = new ResizeObserver(() => {
      const bRect = baselineEl.parentElement!.getBoundingClientRect();
      const oRect = optimizedEl.parentElement!.getBoundingClientRect();
      this.baselineCanvas.resize(bRect.width, bRect.height);
      this.optimizedCanvas.resize(oRect.width, oRect.height);
      this.renderMaps();
    });

    resizeObserver.observe(baselineEl.parentElement!);
    resizeObserver.observe(optimizedEl.parentElement!);

    this.attachCanvasInteractions(baselineEl, () => {
      const cmp = this.evaluateCurrent();
      return cmp.eligible ? cmp.baselineAssignment : null;
    });
    this.attachCanvasInteractions(optimizedEl, () => {
      const cmp = this.evaluateCurrent();
      return cmp.eligible && this.state.isOptimizedRevealed ? cmp.optimizedAssignment : null;
    });
  }

  private attachCanvasInteractions(
    canvasEl: HTMLCanvasElement,
    getAssignment: () => TankAssignment | null,
  ): void {
    const canvasRenderer =
      canvasEl.id === 'canvas-baseline' ? this.baselineCanvas : this.optimizedCanvas;

    canvasEl.addEventListener('click', (event) => {
      const hit = canvasRenderer.hitTest(event.clientX, event.clientY, getAssignment());
      if (hit) {
        this.state.selectedRoofId = hit;
        this.updateUI();
      }
    });

    canvasEl.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        event.preventDefault();
        const idx = ROOF_ORDER.indexOf(this.state.selectedRoofId);
        const nextIdx =
          event.key === 'ArrowRight'
            ? (idx + 1) % ROOF_ORDER.length
            : (idx - 1 + ROOF_ORDER.length) % ROOF_ORDER.length;
        this.state.selectedRoofId = ROOF_ORDER[nextIdx];
        this.updateUI();
      }
    });

    canvasEl.addEventListener('mousemove', (event) => {
      const hit = canvasRenderer.hitTest(event.clientX, event.clientY, getAssignment());
      if (hit !== this.state.hoveredRoofId) {
        this.state.hoveredRoofId = hit;
        canvasEl.style.cursor = hit ? 'pointer' : 'default';
        this.renderMaps();
      }
    });

    canvasEl.addEventListener('mouseleave', () => {
      if (this.state.hoveredRoofId !== null) {
        this.state.hoveredRoofId = null;
        this.renderMaps();
      }
    });
  }

  private bindEvents(): void {
    this.runStormBtn.addEventListener('click', () => this.startStormPlayback());
    this.optimizeBtn.addEventListener('click', () => this.optimizeAndReplay());
    this.resetBtn.addEventListener('click', () => this.resetDemo());

    this.rainSlider.addEventListener('input', () => {
      this.setRainfall(Number(this.rainSlider.value));
    });

    this.preset10Btn.addEventListener('click', () => this.setRainfall(10));
    this.preset30Btn.addEventListener('click', () => this.setRainfall(30));

    for (const roof of SCENARIO_ROOFS) {
      this.roofTabs[roof.id].addEventListener('click', () => {
        this.state.selectedRoofId = roof.id;
        this.updateUI();
      });
      this.roofTabs[roof.id].addEventListener('keydown', (event) => {
        if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
          event.preventDefault();
          const idx = ROOF_ORDER.indexOf(roof.id);
          const nextIdx =
            event.key === 'ArrowRight'
              ? (idx + 1) % ROOF_ORDER.length
              : (idx - 1 + ROOF_ORDER.length) % ROOF_ORDER.length;
          const nextId = ROOF_ORDER[nextIdx];
          this.state.selectedRoofId = nextId;
          this.updateUI();
          this.roofTabs[nextId].focus();
        }
      });
    }

    this.availableCheckbox.addEventListener('change', () => {
      this.setRoofAvailability(this.state.selectedRoofId, this.availableCheckbox.checked);
    });

    this.shareSlider.addEventListener('input', () => {
      const pct = Number(this.shareSlider.value);
      this.setRoofShare(this.state.selectedRoofId, pct / 100);
    });
  }

  private stopActiveAnimations(): void {
    if (this.stormRafId !== null) {
      cancelAnimationFrame(this.stormRafId);
      this.stormRafId = null;
    }
    if (this.moveRafId !== null) {
      cancelAnimationFrame(this.moveRafId);
      this.moveRafId = null;
    }
    if (this.ambientRafId !== null) {
      cancelAnimationFrame(this.ambientRafId);
      this.ambientRafId = null;
    }
    this.state.isPlayingStorm = false;
    this.state.tankMoveTransition = null;
  }

  private setRainfall(rainfallMm: number): void {
    this.stopActiveAnimations();
    const clamped = clampRainfall(
      rainfallMm,
      SCENARIO_DEFAULTS.minRainfallMm,
      SCENARIO_DEFAULTS.maxRainfallMm,
    );
    this.state.finalRainfallMm = clamped;
    this.state.playbackRainfallMm = clamped;
    this.state.hasPlayedOnce = true;
    this.updateUI();
  }

  private setRoofShare(roofId: RoofId, share: number): void {
    const prevCmp = this.evaluateCurrent();
    const prevOpt = prevCmp.eligible ? prevCmp.optimizedAssignment : null;

    this.stopActiveAnimations();
    this.state.sharesByRoof = {
      ...this.state.sharesByRoof,
      [roofId]: clampShare(share),
    };
    if (this.state.hasPlayedOnce) {
      this.state.playbackRainfallMm = this.state.finalRainfallMm;
    }

    const nextCmp = this.evaluateCurrent();
    const nextOpt = nextCmp.eligible ? nextCmp.optimizedAssignment : null;

    if (
      this.state.isOptimizedRevealed &&
      prevOpt &&
      nextOpt &&
      !isSameLayout(prevOpt, nextOpt)
    ) {
      this.animateTankMoveOnly(prevOpt, nextOpt, TANK_MOVE_EDIT_MS);
    } else {
      this.updateUI();
    }
  }

  private setRoofAvailability(roofId: RoofId, available: boolean): void {
    const prevCmp = this.evaluateCurrent();
    const prevOpt = prevCmp.eligible ? prevCmp.optimizedAssignment : null;

    this.stopActiveAnimations();
    this.state.availableByRoof = {
      ...this.state.availableByRoof,
      [roofId]: available,
    };
    if (this.state.hasPlayedOnce) {
      this.state.playbackRainfallMm = this.state.finalRainfallMm;
    }

    const nextCmp = this.evaluateCurrent();
    const nextOpt = nextCmp.eligible ? nextCmp.optimizedAssignment : null;

    if (
      this.state.isOptimizedRevealed &&
      prevOpt &&
      nextOpt &&
      !isSameLayout(prevOpt, nextOpt)
    ) {
      this.animateTankMoveOnly(prevOpt, nextOpt, TANK_MOVE_EDIT_MS);
    } else {
      this.updateUI();
    }
  }

  private animateTankMoveOnly(
    from: TankAssignment,
    to: TankAssignment,
    durationMs: number,
  ): void {
    this.state.tankMoveTransition = { from, to, progress: 0 };
    this.updateUI();

    const startTime = performance.now();
    const tickMove = (now: number) => {
      const progress = Math.min(1, (now - startTime) / durationMs);
      this.state.tankMoveTransition = { from, to, progress };
      this.renderMaps();

      if (progress < 1) {
        this.moveRafId = requestAnimationFrame(tickMove);
      } else {
        this.moveRafId = null;
        this.state.tankMoveTransition = null;
        this.updateUI();
      }
    };

    this.moveRafId = requestAnimationFrame(tickMove);
  }

  private startStormPlayback(): void {
    const cmp = this.evaluateCurrent();
    if (!cmp.eligible) return;

    this.stopActiveAnimations();
    const targetRain = this.state.finalRainfallMm;
    this.state.isPlayingStorm = true;
    this.state.hasPlayedOnce = true;
    this.state.playbackRainfallMm = 0;
    this.updateUI();

    if (targetRain <= 0) {
      this.state.isPlayingStorm = false;
      this.updateUI();
      return;
    }

    const startTime = performance.now();
    const tick = (now: number) => {
      const elapsed = now - startTime;
      const progress = Math.min(1, elapsed / STORM_ANIMATION_MS);
      this.state.playbackRainfallMm = targetRain * progress;
      this.updateUI();

      if (progress < 1) {
        this.stormRafId = requestAnimationFrame(tick);
      } else {
        this.stormRafId = null;
        this.state.isPlayingStorm = false;
        this.state.playbackRainfallMm = targetRain;
        this.updateUI();
      }
    };

    this.stormRafId = requestAnimationFrame(tick);
  }

  /**
   * One-click Optimize: resets tanks to empty, animates the right-side tanks
   * from their previous sites to the calculated sites, and once settled
   * automatically replays the same storm across both maps.
   */
  private optimizeAndReplay(): void {
    const preCmp = this.evaluateCurrent();
    if (!preCmp.eligible) {
      this.state.isOptimizedRevealed = true;
      this.updateUI();
      return;
    }

    const fromAssignment = this.state.isOptimizedRevealed
      ? preCmp.optimizedAssignment
      : preCmp.baselineAssignment;

    this.stopActiveAnimations();
    this.state.isOptimizedRevealed = true;
    this.state.hasPlayedOnce = true;
    // Start replay from empty tanks
    this.state.playbackRainfallMm = 0;

    const nextCmp = this.evaluateCurrent();
    const toAssignment = nextCmp.eligible
      ? nextCmp.optimizedAssignment
      : fromAssignment;

    if (isSameLayout(fromAssignment, toAssignment)) {
      this.startStormPlayback();
      return;
    }

    this.state.tankMoveTransition = {
      from: fromAssignment,
      to: toAssignment,
      progress: 0,
    };
    this.updateUI();

    const startTime = performance.now();
    const tickMove = (now: number) => {
      const progress = Math.min(1, (now - startTime) / TANK_MOVE_OPTIMIZE_MS);
      this.state.tankMoveTransition = {
        from: fromAssignment,
        to: toAssignment,
        progress,
      };
      this.renderMaps();

      if (progress < 1) {
        this.moveRafId = requestAnimationFrame(tickMove);
      } else {
        this.moveRafId = null;
        this.state.tankMoveTransition = null;
        this.startStormPlayback();
      }
    };

    this.moveRafId = requestAnimationFrame(tickMove);
  }

  private resetDemo(): void {
    this.stopActiveAnimations();
    this.state.finalRainfallMm = SCENARIO_DEFAULTS.rainfallMm;
    this.state.playbackRainfallMm = 0;
    this.state.sharesByRoof = createInitialShares();
    this.state.availableByRoof = createInitialAvailability();
    this.state.isOptimizedRevealed = false;
    this.state.hasPlayedOnce = false;
    this.state.selectedRoofId = 'C';
    this.updateUI();
  }

  private evaluateCurrent(): ComparisonResult {
    const roofs = buildRoofAssumptions(
      this.state.sharesByRoof,
      this.state.availableByRoof,
    );
    return evaluateComparison(
      roofs,
      this.state.finalRainfallMm,
      this.state.playbackRainfallMm,
      {
        runoffCoefficient: SCENARIO_DEFAULTS.runoffCoefficient,
        tankCapacityM3: SCENARIO_DEFAULTS.tankCapacityM3,
      },
    );
  }

  private updateUI(): void {
    const roofs = buildRoofAssumptions(
      this.state.sharesByRoof,
      this.state.availableByRoof,
    );
    const cmp = this.evaluateCurrent();

    // Controls
    this.rainSlider.value = String(this.state.finalRainfallMm);
    this.rainReadoutEl.textContent = `${this.state.finalRainfallMm.toFixed(0)} mm`;
    this.preset10Btn.classList.toggle('btn--preset-active', this.state.finalRainfallMm === 10);
    this.preset30Btn.classList.toggle('btn--preset-active', this.state.finalRainfallMm === 30);

    this.runStormBtn.disabled = !cmp.eligible;
    this.optimizeBtn.disabled = !cmp.eligible;
    this.runStormBtn.textContent = this.state.isPlayingStorm
      ? 'Running…'
      : this.state.hasPlayedOnce
        ? 'Replay storm'
        : 'Run storm';

    // Handle fewer than two eligible roofs cleanly
    if (!cmp.eligible) {
      const msg =
        'A three-tank plan needs two available sites. Mark another roof available for installation to compare placements.';
      this.stormStatusEl.textContent = `Rain: ${this.state.playbackRainfallMm.toFixed(1)} / ${this.state.finalRainfallMm.toFixed(0)} mm`;
      this.deltaReadoutEl.className = 'delta-readout delta-readout--warn';
      this.deltaReadoutEl.textContent = `${cmp.eligibleCount}/4 sites available (need ≥2)`;

      this.baselineAssignmentEl.textContent = 'No eligible 2-site layout';
      this.baselineCapturedEl.textContent = '—';
      this.baselineUnusedEl.textContent = 'Unavailable';
      this.baselineUnusedEl.className = 'unused-total';
      this.baselineNoticeEl.hidden = false;
      this.baselineNoticeTextEl.textContent = msg;

      this.optimizedAssignmentEl.textContent = 'No eligible 2-site layout';
      this.optimizedCapturedEl.textContent = '—';
      this.optimizedUnusedEl.textContent = 'Unavailable';
      this.optimizedUnusedEl.className = 'unused-total';
      this.optimizedPromptEl.hidden = true;
      this.optimizedNoticeEl.hidden = false;
      this.optimizedNoticeTextEl.textContent = msg;

      this.updateInspector(roofs, cmp);
      this.renderMaps(cmp);
      return;
    }

    this.baselineNoticeEl.hidden = true;
    this.optimizedNoticeEl.hidden = true;

    const {
      baselinePlayback,
      optimizedPlayback,
      optimizedFinal,
      baselineAssignment,
      captureDifferencePlaybackM3,
      isTieFinal,
      isTiePlayback,
    } = cmp;

    this.stormStatusEl.textContent = `Storm: ${this.state.playbackRainfallMm.toFixed(1)} / ${this.state.finalRainfallMm.toFixed(0)} mm`;

    // Comparison delta readout
    this.deltaReadoutEl.className = 'delta-readout';
    if (!this.state.isOptimizedRevealed) {
      this.deltaReadoutEl.classList.add('delta-readout--tie');
      this.deltaReadoutEl.textContent = 'Optimize to compare';
    } else if (isTieFinal && (!this.state.isPlayingStorm || isTiePlayback)) {
      this.deltaReadoutEl.classList.add('delta-readout--tie');
      this.deltaReadoutEl.textContent = 'Same capture';
    } else if (isTiePlayback) {
      this.deltaReadoutEl.classList.add('delta-readout--tie');
      this.deltaReadoutEl.textContent = 'Same capture so far';
    } else {
      const sign = captureDifferencePlaybackM3 >= 0 ? '+' : '';
      this.deltaReadoutEl.textContent = `${sign}${formatM3(captureDifferencePlaybackM3)} vs baseline`;
    }

    // Baseline card
    this.baselineAssignmentEl.textContent = `Tanks: ${formatLayoutLabel(baselinePlayback.assignment)}`;
    this.baselineCapturedEl.textContent = formatM3(baselinePlayback.totalCapturedM3);
    const baseUnused = formatUnusedCapacity(
      baselinePlayback.unusedCapacityM3,
      baselinePlayback.totalCapacityM3,
    );
    this.baselineUnusedEl.textContent = baseUnused.text;
    this.baselineUnusedEl.className = baseUnused.isFull
      ? 'unused-total unused-total--full'
      : 'unused-total';

    // Optimized card
    this.optimizedPromptEl.hidden = this.state.isOptimizedRevealed;
    if (this.state.isOptimizedRevealed) {
      const tieSuffix = isSameLayout(optimizedFinal.assignment, baselineAssignment)
        ? ' (baseline retained)'
        : '';
      this.optimizedAssignmentEl.textContent = `Tanks: ${formatLayoutLabel(optimizedPlayback.assignment)}${tieSuffix}`;
      this.optimizedCapturedEl.textContent = formatM3(optimizedPlayback.totalCapturedM3);
      const optUnused = formatUnusedCapacity(
        optimizedPlayback.unusedCapacityM3,
        optimizedPlayback.totalCapacityM3,
      );
      this.optimizedUnusedEl.textContent = optUnused.text;
      this.optimizedUnusedEl.className = optUnused.isFull
        ? 'unused-total unused-total--full'
        : 'unused-total';
    } else {
      this.optimizedAssignmentEl.textContent = 'Waiting to optimize';
      this.optimizedCapturedEl.textContent = '—';
      this.optimizedUnusedEl.textContent = '3 × 40 m³ ready';
      this.optimizedUnusedEl.className = 'unused-total';
    }

    this.updateInspector(roofs, cmp);
    this.renderMaps(cmp);
  }

  private updateInspector(roofs: readonly RoofAssumption[], cmp: ComparisonResult): void {
    const roofId = this.state.selectedRoofId;
    const roofConfig = SCENARIO_ROOFS.find((r) => r.id === roofId)!;
    const isAvailable = this.state.availableByRoof[roofId];
    const sharePct = Math.round(this.state.sharesByRoof[roofId] * 100);

    for (const id of ROOF_ORDER) {
      const tab = this.roofTabs[id];
      tab.classList.toggle('roof-tab--active', id === roofId);
      tab.classList.toggle('roof-tab--excluded', !this.state.availableByRoof[id]);
      tab.setAttribute('aria-pressed', String(id === roofId));
    }

    this.inspectorTitleEl.textContent = `Roof ${roofId}`;
    this.inspectorMetaEl.innerHTML = `
      <span>Footprint ID ${roofConfig.objectId}</span>
      <span>${roofConfig.areaM2.toLocaleString()} m² footprint</span>
      <span>Storm ${this.state.playbackRainfallMm.toFixed(1)} mm</span>
    `;

    this.availableCheckbox.checked = isAvailable;
    this.shareSlider.value = String(sharePct);
    this.sharePctEl.textContent = `${sharePct}%`;

    // Show exclusion loss explicitly when selected roof is excluded (or any roof is excluded)
    const excludedRoofs = roofs.filter((r) => !r.available);
    if (!isAvailable && cmp.eligible) {
      const lossInfo = computeExclusionLoss(
        roofs,
        roofId,
        this.state.finalRainfallMm,
        {
          runoffCoefficient: SCENARIO_DEFAULTS.runoffCoefficient,
          tankCapacityM3: SCENARIO_DEFAULTS.tankCapacityM3,
        },
      );
      if (lossInfo && lossInfo.lossM3 > 0.05) {
        this.exclusionNoteEl.hidden = false;
        this.exclusionNoteEl.textContent = `${lossInfo.lossM3.toFixed(1)} m³ less than with ${roofId} available`;
      } else {
        this.exclusionNoteEl.hidden = false;
        this.exclusionNoteEl.textContent = `Excluded from placement`;
      }
    } else if (excludedRoofs.length > 0 && cmp.eligible) {
      const firstExcluded = excludedRoofs[0];
      const lossInfo = computeExclusionLoss(
        roofs,
        firstExcluded.id,
        this.state.finalRainfallMm,
        {
          runoffCoefficient: SCENARIO_DEFAULTS.runoffCoefficient,
          tankCapacityM3: SCENARIO_DEFAULTS.tankCapacityM3,
        },
      );
      if (lossInfo && lossInfo.lossM3 > 0.05) {
        this.exclusionNoteEl.hidden = false;
        this.exclusionNoteEl.textContent = `${firstExcluded.id} excluded: ${lossInfo.lossM3.toFixed(1)} m³ less than with ${firstExcluded.id} available`;
      } else {
        this.exclusionNoteEl.hidden = false;
        this.exclusionNoteEl.textContent = `${excludedRoofs.map((r) => r.id).join(', ')} excluded`;
      }
    } else {
      this.exclusionNoteEl.hidden = true;
    }

    // Flow breakdown column
    if (!cmp.eligible) {
      const emptyRoof = cmp.emptyEvaluation.roofs[roofId];
      this.flowBoxEl.innerHTML = `
        <div class="verify-title">Modeled roof runoff</div>
        <div class="flow-chain">${emptyRoof.runoffM3.toFixed(2)} m³ roof runoff → 0.00 m³ stored</div>
        <div class="flow-metrics-row">
          <span>Needs ≥2 available sites to place tanks</span>
        </div>
      `;
    } else {
      const baseRoof = cmp.baselinePlayback.roofs[roofId];
      const optRoof = cmp.optimizedPlayback.roofs[roofId];
      const primaryPlanName = this.state.isOptimizedRevealed
        ? 'Optimized placement'
        : 'Biggest roofs first';
      const primaryRoof: RoofEvaluation = this.state.isOptimizedRevealed ? optRoof : baseRoof;
      const secondaryPlanName = this.state.isOptimizedRevealed
        ? 'Biggest roofs first'
        : 'Optimized placement';
      const secondaryRoof: RoofEvaluation = this.state.isOptimizedRevealed ? baseRoof : optRoof;

      const tankText =
        primaryRoof.tankCount === 0
          ? '0 tanks'
          : `${primaryRoof.tankCount} ${primaryRoof.tankCount === 1 ? 'tank' : 'tanks'} (${primaryRoof.capacityM3} m³)`;

      const secondarySummary =
        !this.state.isOptimizedRevealed
          ? 'Click Optimize placement to compare optimized roof allocation.'
          : `${secondaryPlanName}: ${secondaryRoof.tankCount} ${secondaryRoof.tankCount === 1 ? 'tank' : 'tanks'} · ${secondaryRoof.capturedM3.toFixed(2)} m³ captured · ${secondaryRoof.bypassM3.toFixed(2)} m³ bypass · ${secondaryRoof.overflowM3.toFixed(2)} m³ overflow`;

      this.flowBoxEl.innerHTML = `
        <div class="verify-title">${primaryPlanName} · ${tankText}</div>
        <div class="flow-chain">
          ${primaryRoof.runoffM3.toFixed(2)} m³ roof runoff → ${primaryRoof.connectedRunoffM3.toFixed(2)} m³ reaches storage → <span class="val-blue">${primaryRoof.capturedM3.toFixed(2)} m³ captured</span>
        </div>
        <div class="flow-metrics-row">
          <span>Bypass: <span class="val-amber">${primaryRoof.bypassM3.toFixed(2)} m³</span></span>
          <span>Overflow: <span class="val-amber">${primaryRoof.overflowM3.toFixed(2)} m³</span></span>
          <span>Uncaptured total: <strong>${primaryRoof.uncapturedM3.toFixed(2)} m³</strong></span>
        </div>
        <div class="secondary-plan-line">${secondarySummary}</div>
      `;
    }

    // What-to-verify threshold column
    const threshold = analyzeShareThreshold(
      roofs,
      roofId,
      this.state.finalRainfallMm,
      {
        runoffCoefficient: SCENARIO_DEFAULTS.runoffCoefficient,
        tankCapacityM3: SCENARIO_DEFAULTS.tankCapacityM3,
      },
    );
    this.verifyBoxEl.innerHTML = this.renderVerifyHTML(threshold);
  }

  private renderVerifyHTML(insight: ThresholdInsight): string {
    if (insight.kind === 'insufficient_sites') {
      return `
        <div class="verify-title">What to verify</div>
        <p class="verify-copy">Mark at least two roofs available for installation to evaluate placement thresholds.</p>
      `;
    }

    if (insight.kind === 'unavailable') {
      const lossLine =
        insight.lossIfExcludedM3 > 0.05
          ? `Excluding Roof ${insight.roofId} gives <strong>${insight.lossIfExcludedM3.toFixed(1)} m³ less than with ${insight.roofId} available</strong> (${formatLayoutLabel(insight.layoutWithRoofAvailable)} vs ${formatLayoutLabel(insight.layoutCurrent)}).`
          : `At this storm depth, excluding Roof ${insight.roofId} does not reduce maximum capture.`;
      return `
        <div class="verify-title">What to verify</div>
        <p class="verify-copy">Verify whether Roof ${insight.roofId} is actually unbuildable or leased elsewhere. ${lossLine}</p>
      `;
    }

    if (insight.kind === 'no_switch') {
      return `
        <div class="verify-title">What to verify</div>
        <p class="verify-copy">Across 0–100% connectable share at this rainfall, optimal placement remains <strong>${formatLayoutLabel(insight.currentAssignment)}</strong> (${insight.currentTankCount} ${insight.currentTankCount === 1 ? 'tank' : 'tanks'} on Roof ${insight.roofId}).</p>
        <p class="verify-sub">Derived from 1% solver sweep holding other roofs constant.</p>
      `;
    }

    // Threshold case
    const belowLabel = formatLayoutLabel(insight.belowAssignment);
    const aboveLabel = formatLayoutLabel(insight.aboveAssignment);
    const approxLabel =
      insight.belowMaxPct === 60 && insight.aboveMinPct === 61
        ? 'about 60%'
        : `about ${insight.aboveMinPct}%`;

    let headline = `Verify whether ${approxLabel} of roof ${insight.roofId} can feed the tanks.`;
    let sideDetail = `At ≤${insight.belowMaxPct}%, ${belowLabel} applies; at ≥${insight.aboveMinPct}%, ${aboveLabel} applies.`;

    if (insight.belowTankCount === 1 && insight.aboveTankCount === 2) {
      sideDetail = `Below that threshold (≤${insight.belowMaxPct}%), the second tank goes to ${insight.secondTankTargetBelow} (${belowLabel}). At ≥${insight.aboveMinPct}%, it moves to ${insight.roofId} (${aboveLabel}).`;
    } else if (insight.belowTankCount === 2 && insight.aboveTankCount === 1) {
      sideDetail = `At ≤${insight.belowMaxPct}%, ${belowLabel} applies; above it (≥${insight.aboveMinPct}%), ${aboveLabel} applies.`;
    }

    return `
      <div class="verify-title">What to verify</div>
      <p class="verify-copy">${headline} ${sideDetail}</p>
      <p class="verify-sub">Approximate 1% solver sweep at current rainfall &amp; availability.</p>
    `;
  }

  private renderMaps(precomputed?: ComparisonResult): void {
    const cmp = precomputed ?? this.evaluateCurrent();
    const now = performance.now();

    if (!cmp.eligible) {
      this.baselineCanvas.render({
        layout: cmp.emptyEvaluation,
        hasValidPlan: false,
        selectedRoofId: this.state.selectedRoofId,
        hoveredRoofId: this.state.hoveredRoofId,
        tankMoveTransition: null,
        isPlayingStorm: false,
        animClockMs: now,
      });
      this.optimizedCanvas.render({
        layout: cmp.emptyEvaluation,
        hasValidPlan: false,
        selectedRoofId: this.state.selectedRoofId,
        hoveredRoofId: this.state.hoveredRoofId,
        tankMoveTransition: null,
        isPlayingStorm: false,
        animClockMs: now,
      });
      return;
    }

    this.baselineCanvas.render({
      layout: cmp.baselinePlayback,
      hasValidPlan: true,
      selectedRoofId: this.state.selectedRoofId,
      hoveredRoofId: this.state.hoveredRoofId,
      tankMoveTransition: null,
      isPlayingStorm: this.state.isPlayingStorm,
      animClockMs: now,
    });

    this.optimizedCanvas.render({
      layout: this.state.isOptimizedRevealed
        ? cmp.optimizedPlayback
        : cmp.baselinePlayback,
      hasValidPlan: true,
      hideTanks: !this.state.isOptimizedRevealed,
      selectedRoofId: this.state.selectedRoofId,
      hoveredRoofId: this.state.hoveredRoofId,
      tankMoveTransition: this.state.tankMoveTransition,
      isPlayingStorm: this.state.isPlayingStorm,
      animClockMs: now,
    });
  }
}
