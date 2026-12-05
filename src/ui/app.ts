import { loadFootprintGeometry, type FootprintGeometryDataset } from '../data/geometryLoader';
import { SCENARIO_DEFAULTS, SCENARIO_ROOFS, type RoofId } from '../data/scenario';
import {
  BASELINE_LAYOUT,
  clampRainfall,
  clampShare,
  evaluateComparison,
  formatLayoutLabel,
  isSameLayout,
  type ComparisonEvaluation,
  type LayoutEvaluation,
  type RoofAssumption,
  type RoofEvaluation,
  type TankAssignment,
} from '../model/catchment';
import { FootprintMapCanvas, type TankMoveTransition } from './mapRenderer';

interface AppState {
  finalRainfallMm: number;
  playbackRainfallMm: number;
  sharesByRoof: Record<RoofId, number>;
  selectedRoofId: RoofId;
  hoveredRoofId: RoofId | null;
  isOptimizedRevealed: boolean;
  isPlayingStorm: boolean;
  hasPlayedOnce: boolean;
  tankMoveTransition: TankMoveTransition | null;
}

const STORM_ANIMATION_MS = 2200;
const TANK_MOVE_MS = 700;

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

function buildRoofAssumptions(sharesByRoof: Record<RoofId, number>): RoofAssumption[] {
  return SCENARIO_ROOFS.map((roof) => ({
    id: roof.id,
    objectId: roof.objectId,
    areaM2: roof.areaM2,
    connectableShare: sharesByRoof[roof.id],
  }));
}

export class CatchmentShiftApp {
  private readonly root: HTMLElement;
  private readonly geometry: FootprintGeometryDataset;
  private state: AppState;

  private baselineCanvas!: FootprintMapCanvas;
  private optimizedCanvas!: FootprintMapCanvas;
  private stormRafId: number | null = null;
  private moveRafId: number | null = null;

  // DOM references updated without rebuilding the whole tree on slider drags
  private runStormBtn!: HTMLButtonElement;
  private optimizeBtn!: HTMLButtonElement;
  private resetBtn!: HTMLButtonElement;
  private rainSlider!: HTMLInputElement;
  private rainValueEl!: HTMLElement;
  private preset10Btn!: HTMLButtonElement;
  private preset30Btn!: HTMLButtonElement;
  private stormProgressTextEl!: HTMLElement;
  private stormProgressFillEl!: HTMLElement;
  private deltaBannerEl!: HTMLElement;

  private baselineAssignmentEl!: HTMLElement;
  private baselineCapturedEl!: HTMLElement;
  private baselineUncapturedEl!: HTMLElement;
  private optimizedAssignmentEl!: HTMLElement;
  private optimizedCapturedEl!: HTMLElement;
  private optimizedUncapturedEl!: HTMLElement;
  private optimizedOverlayEl!: HTMLElement;
  private overlayOptimizeBtn!: HTMLButtonElement;

  private roofTabs: Record<RoofId, HTMLButtonElement> = {} as Record<RoofId, HTMLButtonElement>;
  private inspectorTitleEl!: HTMLElement;
  private inspectorMetaEl!: HTMLElement;
  private shareSlider!: HTMLInputElement;
  private shareValueEl!: HTMLElement;
  private inspectorRunoffEl!: HTMLElement;
  private inspectorConnectedBaselineEl!: HTMLElement;
  private inspectorBaselineBoxEl!: HTMLElement;
  private inspectorOptimizedBoxEl!: HTMLElement;
  private inspectorNoteEl!: HTMLElement;

  constructor(root: HTMLElement) {
    this.root = root;
    this.geometry = loadFootprintGeometry(SCENARIO_ROOFS);
    this.state = {
      finalRainfallMm: SCENARIO_DEFAULTS.rainfallMm,
      playbackRainfallMm: 0,
      sharesByRoof: createInitialShares(),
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
    const viewBadgeClass =
      this.geometry.mode === 'schematic' ? 'view-pill view-pill--schematic' : 'view-pill';
    const viewBadgeText =
      this.geometry.mode === 'schematic' ? 'Schematic view' : 'Offline bundled footprints';

    this.root.innerHTML = `
      <div class="shell">
        <header class="app-header">
          <div class="brand-block">
            <h1>Catchment Shift</h1>
            <p class="brand-subtitle">Place three tanks. Compare how much rain they capture.</p>
          </div>
          <div class="meta-block">
            <div class="meta-copy">Real building footprints · Example storm and drainage assumptions.</div>
            <div class="meta-links">
              <span class="${viewBadgeClass}">${viewBadgeText}</span>
              <a href="${SCENARIO_DEFAULTS.dataSourceUrl}" target="_blank" rel="noreferrer noopener">
                ${SCENARIO_DEFAULTS.dataSourceLabel}
              </a>
            </div>
          </div>
        </header>

        <section class="controls-bar" aria-label="Storm and placement controls">
          <div class="action-buttons">
            <button type="button" id="btn-run-storm" class="btn btn--primary">Run storm</button>
            <button type="button" id="btn-optimize" class="btn btn--accent">Optimize placement</button>
            <button type="button" id="btn-reset" class="btn">Reset</button>
          </div>
          <div class="rain-controls">
            <div class="rain-slider-group">
              <label for="rain-slider">Storm rainfall</label>
              <input
                id="rain-slider"
                type="range"
                min="${SCENARIO_DEFAULTS.minRainfallMm}"
                max="${SCENARIO_DEFAULTS.maxRainfallMm}"
                step="1"
                value="${this.state.finalRainfallMm}"
              />
              <span id="rain-value" class="rain-value"></span>
            </div>
            <div class="presets-group" role="group" aria-label="Rainfall presets">
              <button type="button" id="btn-preset-10" class="btn btn--preset">10 mm</button>
              <button type="button" id="btn-preset-30" class="btn btn--preset">30 mm</button>
            </div>
          </div>
        </section>

        <section class="comparison-strip" aria-live="polite">
          <div class="storm-progress-info">
            <span id="storm-progress-text"></span>
            <div class="storm-progress-bar" aria-hidden="true">
              <div id="storm-progress-fill" class="storm-progress-fill"></div>
            </div>
          </div>
          <div id="delta-banner" class="delta-banner"></div>
          <div class="legend-group" aria-label="Map legend">
            <span class="legend-item"><span class="swatch swatch--cyan"></span>Stored water (40 m³/tank)</span>
            <span class="legend-item"><span class="swatch swatch--amber"></span>Uncaptured runoff / overflow</span>
          </div>
        </section>

        <main class="cards-grid">
          <article class="plan-card" aria-label="Biggest roofs first plan">
            <div class="plan-card-header">
              <div class="plan-title-row">
                <h2>Biggest roofs first</h2>
                <div id="baseline-assignment" class="plan-assignment-tag"></div>
              </div>
              <div class="plan-metrics">
                <div class="metric-captured">
                  <span id="baseline-captured" class="metric-value"></span>
                  <span class="metric-label">Modeled capture</span>
                </div>
                <div class="metric-uncaptured">
                  <span id="baseline-uncaptured" class="metric-value"></span>
                  <span class="metric-label">Uncaptured</span>
                </div>
              </div>
            </div>
            <div class="map-frame">
              <canvas id="canvas-baseline" class="map-canvas" aria-label="Baseline tank placement map"></canvas>
            </div>
          </article>

          <article class="plan-card plan-card--optimized" aria-label="Optimized placement plan">
            <div class="plan-card-header">
              <div class="plan-title-row">
                <h2>Optimized placement</h2>
                <div id="optimized-assignment" class="plan-assignment-tag"></div>
              </div>
              <div class="plan-metrics">
                <div class="metric-captured">
                  <span id="optimized-captured" class="metric-value"></span>
                  <span class="metric-label">Modeled capture</span>
                </div>
                <div class="metric-uncaptured">
                  <span id="optimized-uncaptured" class="metric-value"></span>
                  <span class="metric-label">Uncaptured</span>
                </div>
              </div>
            </div>
            <div class="map-frame">
              <canvas id="canvas-optimized" class="map-canvas" aria-label="Optimized tank placement map"></canvas>
              <div id="optimized-overlay" class="map-reveal-overlay">
                <p>Evaluate all 12 three-tank placements across roofs A–D to maximize modeled roof runoff capture.</p>
                <button type="button" id="btn-overlay-optimize" class="btn btn--accent">Optimize placement</button>
              </div>
            </div>
          </article>
        </main>

        <section class="inspector-card" aria-label="Roof inspector">
          <div class="inspector-header">
            <div class="inspector-title-group">
              <h3 id="inspector-title">Roof inspector</h3>
              <div class="roof-tabs" role="tablist" aria-label="Select roof">
                <button type="button" class="roof-tab" data-roof="A">Roof A</button>
                <button type="button" class="roof-tab" data-roof="B">Roof B</button>
                <button type="button" class="roof-tab" data-roof="C">Roof C</button>
                <button type="button" class="roof-tab" data-roof="D">Roof D</button>
              </div>
            </div>
            <div id="inspector-meta" class="inspector-meta"></div>
          </div>

          <div class="inspector-body">
            <div class="inspector-control-box">
              <div class="share-slider-row">
                <label for="share-slider"><strong>Connectable share</strong></label>
                <input id="share-slider" type="range" min="0" max="100" step="1" />
                <span id="share-value" class="share-pct"></span>
              </div>
              <div class="inspector-kv-grid">
                <div class="kv-item">
                  <span class="kv-label">Modeled runoff</span>
                  <span id="inspector-runoff" class="kv-val"></span>
                </div>
                <div class="kv-item">
                  <span class="kv-label">Max connectable</span>
                  <span id="inspector-connectable" class="kv-val kv-val--cyan"></span>
                </div>
              </div>
              <p id="inspector-note" class="inspector-note"></p>
            </div>

            <div id="inspector-baseline-box" class="inspector-plan-box"></div>
            <div id="inspector-optimized-box" class="inspector-plan-box"></div>
          </div>
        </section>
      </div>
    `;

    this.runStormBtn = this.root.querySelector('#btn-run-storm')!;
    this.optimizeBtn = this.root.querySelector('#btn-optimize')!;
    this.resetBtn = this.root.querySelector('#btn-reset')!;
    this.rainSlider = this.root.querySelector('#rain-slider')!;
    this.rainValueEl = this.root.querySelector('#rain-value')!;
    this.preset10Btn = this.root.querySelector('#btn-preset-10')!;
    this.preset30Btn = this.root.querySelector('#btn-preset-30')!;
    this.stormProgressTextEl = this.root.querySelector('#storm-progress-text')!;
    this.stormProgressFillEl = this.root.querySelector('#storm-progress-fill')!;
    this.deltaBannerEl = this.root.querySelector('#delta-banner')!;

    this.baselineAssignmentEl = this.root.querySelector('#baseline-assignment')!;
    this.baselineCapturedEl = this.root.querySelector('#baseline-captured')!;
    this.baselineUncapturedEl = this.root.querySelector('#baseline-uncaptured')!;
    this.optimizedAssignmentEl = this.root.querySelector('#optimized-assignment')!;
    this.optimizedCapturedEl = this.root.querySelector('#optimized-captured')!;
    this.optimizedUncapturedEl = this.root.querySelector('#optimized-uncaptured')!;
    this.optimizedOverlayEl = this.root.querySelector('#optimized-overlay')!;
    this.overlayOptimizeBtn = this.root.querySelector('#btn-overlay-optimize')!;

    this.inspectorTitleEl = this.root.querySelector('#inspector-title')!;
    this.inspectorMetaEl = this.root.querySelector('#inspector-meta')!;
    this.shareSlider = this.root.querySelector('#share-slider')!;
    this.shareValueEl = this.root.querySelector('#share-value')!;
    this.inspectorRunoffEl = this.root.querySelector('#inspector-runoff')!;
    this.inspectorConnectedBaselineEl = this.root.querySelector('#inspector-connectable')!;
    this.inspectorBaselineBoxEl = this.root.querySelector('#inspector-baseline-box')!;
    this.inspectorOptimizedBoxEl = this.root.querySelector('#inspector-optimized-box')!;
    this.inspectorNoteEl = this.root.querySelector('#inspector-note')!;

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

    this.attachCanvasInteractions(baselineEl, () => BASELINE_LAYOUT);
    this.attachCanvasInteractions(optimizedEl, () => this.evaluateCurrent().optimizedFinal.assignment);
  }

  private attachCanvasInteractions(
    canvasEl: HTMLCanvasElement,
    getAssignment: () => TankAssignment,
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
    this.optimizeBtn.addEventListener('click', () => this.revealOptimizedPlacement());
    this.overlayOptimizeBtn.addEventListener('click', () => this.revealOptimizedPlacement());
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
    }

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
    this.stopActiveAnimations();
    this.state.sharesByRoof = {
      ...this.state.sharesByRoof,
      [roofId]: clampShare(share),
    };
    if (this.state.hasPlayedOnce) {
      this.state.playbackRainfallMm = this.state.finalRainfallMm;
    }
    this.updateUI();
  }

  private startStormPlayback(): void {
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

  private revealOptimizedPlacement(): void {
    const previousAssignment = this.state.isOptimizedRevealed
      ? this.evaluateCurrent().optimizedFinal.assignment
      : BASELINE_LAYOUT;

    this.stopActiveAnimations();
    this.state.isOptimizedRevealed = true;
    const nextAssignment = this.evaluateCurrent().optimizedFinal.assignment;

    if (!isSameLayout(previousAssignment, nextAssignment)) {
      this.state.tankMoveTransition = {
        from: previousAssignment,
        to: nextAssignment,
        progress: 0,
      };
      this.updateUI();

      const startTime = performance.now();
      const tickMove = (now: number) => {
        const progress = Math.min(1, (now - startTime) / TANK_MOVE_MS);
        this.state.tankMoveTransition = {
          from: previousAssignment,
          to: nextAssignment,
          progress,
        };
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
    } else {
      this.updateUI();
    }
  }

  private resetDemo(): void {
    this.stopActiveAnimations();
    this.state.finalRainfallMm = SCENARIO_DEFAULTS.rainfallMm;
    this.state.playbackRainfallMm = 0;
    this.state.sharesByRoof = createInitialShares();
    this.state.isOptimizedRevealed = false;
    this.state.hasPlayedOnce = false;
    this.state.selectedRoofId = 'C';
    this.updateUI();
  }

  private evaluateCurrent(): ComparisonEvaluation {
    const roofs = buildRoofAssumptions(this.state.sharesByRoof);
    return evaluateComparison(
      roofs,
      this.state.finalRainfallMm,
      this.state.playbackRainfallMm,
      {
        runoffCoefficient: SCENARIO_DEFAULTS.runoffCoefficient,
        tankCapacityM3: SCENARIO_DEFAULTS.tankCapacityM3,
      },
      BASELINE_LAYOUT,
    );
  }

  private updateUI(): void {
    const comparison = this.evaluateCurrent();
    const {
      baselinePlayback,
      optimizedPlayback,
      optimizedFinal,
      captureDifferencePlaybackM3,
      isTieFinal,
      isTiePlayback,
    } = comparison;

    // Controls
    this.rainSlider.value = String(this.state.finalRainfallMm);
    this.rainValueEl.textContent = `${this.state.finalRainfallMm.toFixed(0)} mm`;
    this.preset10Btn.classList.toggle('btn--preset-active', this.state.finalRainfallMm === 10);
    this.preset30Btn.classList.toggle('btn--preset-active', this.state.finalRainfallMm === 30);

    this.runStormBtn.textContent = this.state.isPlayingStorm
      ? 'Running storm…'
      : this.state.hasPlayedOnce
        ? 'Replay storm'
        : 'Run storm';
    this.optimizeBtn.textContent = this.state.isOptimizedRevealed
      ? 'Re-optimize placement'
      : 'Optimize placement';

    // Progress bar & comparison banner
    const pct =
      this.state.finalRainfallMm > 0
        ? (this.state.playbackRainfallMm / this.state.finalRainfallMm) * 100
        : 0;
    this.stormProgressFillEl.style.width = `${Math.min(100, Math.max(0, pct))}%`;
    this.stormProgressTextEl.textContent = `Cumulative rain: ${this.state.playbackRainfallMm.toFixed(1)} / ${this.state.finalRainfallMm.toFixed(0)} mm · Total roof runoff: ${formatM3(baselinePlayback.totalRunoffM3)}`;

    this.deltaBannerEl.className = 'delta-banner';
    if (!this.state.isOptimizedRevealed) {
      this.deltaBannerEl.classList.add('delta-banner--masked');
      this.deltaBannerEl.textContent = 'Run storm or click Optimize placement to compare';
    } else if (isTieFinal && (!this.state.isPlayingStorm || isTiePlayback)) {
      this.deltaBannerEl.classList.add('delta-banner--tie');
      this.deltaBannerEl.textContent = 'Same capture (baseline retained on tie)';
    } else if (isTiePlayback) {
      this.deltaBannerEl.classList.add('delta-banner--tie');
      this.deltaBannerEl.textContent = 'Same capture so far';
    } else {
      const sign = captureDifferencePlaybackM3 >= 0 ? '+' : '';
      this.deltaBannerEl.textContent = `Difference: ${sign}${formatM3(captureDifferencePlaybackM3)} captured`;
    }

    // Baseline card
    this.baselineAssignmentEl.textContent = `Tanks: ${formatLayoutLabel(baselinePlayback.assignment)}`;
    this.baselineCapturedEl.textContent = formatM3(baselinePlayback.totalCapturedM3);
    this.baselineUncapturedEl.textContent = formatM3(baselinePlayback.totalUncapturedM3);

    // Optimized card
    this.optimizedOverlayEl.hidden = this.state.isOptimizedRevealed;
    if (this.state.isOptimizedRevealed) {
      const tieNote = isSameLayout(optimizedFinal.assignment, BASELINE_LAYOUT)
        ? ' (baseline retained)'
        : '';
      this.optimizedAssignmentEl.textContent = `Tanks: ${formatLayoutLabel(optimizedPlayback.assignment)}${tieNote}`;
      this.optimizedCapturedEl.textContent = formatM3(optimizedPlayback.totalCapturedM3);
      this.optimizedUncapturedEl.textContent = formatM3(optimizedPlayback.totalUncapturedM3);
    } else {
      this.optimizedAssignmentEl.textContent = 'Placement hidden until optimized';
      this.optimizedCapturedEl.textContent = '—';
      this.optimizedUncapturedEl.textContent = '—';
    }

    this.updateInspector(baselinePlayback, optimizedPlayback);
    this.renderMaps(comparison);
  }

  private updateInspector(
    baselineEval: LayoutEvaluation,
    optimizedEval: LayoutEvaluation,
  ): void {
    const roofId = this.state.selectedRoofId;
    const roofConfig = SCENARIO_ROOFS.find((r) => r.id === roofId)!;
    const baseRoof = baselineEval.roofs[roofId];
    const optRoof = optimizedEval.roofs[roofId];

    for (const id of Object.keys(this.roofTabs) as RoofId[]) {
      this.roofTabs[id].classList.toggle('roof-tab--active', id === roofId);
    }

    this.inspectorTitleEl.textContent = `Roof ${roofId} inspector`;
    this.inspectorMetaEl.innerHTML = `
      <span>Footprint ID: <strong>${roofConfig.objectId}</strong></span>
      <span>Area: <strong>${roofConfig.areaM2.toLocaleString()} m²</strong></span>
      <span>Playback depth: <strong>${this.state.playbackRainfallMm.toFixed(1)} mm</strong></span>
    `;

    const sharePct = Math.round(this.state.sharesByRoof[roofId] * 100);
    this.shareSlider.value = String(sharePct);
    this.shareValueEl.textContent = `${sharePct}%`;

    const potentialConnected = baseRoof.runoffM3 * this.state.sharesByRoof[roofId];
    this.inspectorRunoffEl.textContent = formatM3(baseRoof.runoffM3, 2);
    this.inspectorConnectedBaselineEl.textContent = formatM3(potentialConnected, 2);

    this.inspectorBaselineBoxEl.innerHTML = this.renderInspectorPlanHTML(
      'Biggest roofs first',
      baseRoof,
    );

    if (this.state.isOptimizedRevealed) {
      this.inspectorOptimizedBoxEl.innerHTML = this.renderInspectorPlanHTML(
        'Optimized placement',
        optRoof,
      );
    } else {
      this.inspectorOptimizedBoxEl.innerHTML = `
        <div class="inspector-plan-title">
          <span>Optimized placement</span>
          <span>Not yet revealed</span>
        </div>
        <p class="inspector-note">Press <strong>Optimize placement</strong> to inspect how tanks reallocate to this roof.</p>
      `;
    }

    const activeRoof = this.state.isOptimizedRevealed ? optRoof : baseRoof;
    this.inspectorNoteEl.innerHTML = this.buildInspectorExplanation(activeRoof);
  }

  private renderInspectorPlanHTML(title: string, roof: RoofEvaluation): string {
    const tankLabel =
      roof.tankCount === 0
        ? 'No tanks (0 m³)'
        : `${roof.tankCount} ${roof.tankCount === 1 ? 'tank' : 'tanks'} (${roof.capacityM3} m³)`;

    return `
      <div class="inspector-plan-title">
        <span>${title}</span>
        <span>${tankLabel}</span>
      </div>
      <div class="inspector-kv-grid">
        <div class="kv-item">
          <span class="kv-label">Modeled capture</span>
          <span class="kv-val kv-val--cyan">${formatM3(roof.capturedM3, 2)}</span>
        </div>
        <div class="kv-item">
          <span class="kv-label">Connected runoff</span>
          <span class="kv-val">${formatM3(roof.connectedRunoffM3, 2)}</span>
        </div>
        <div class="kv-item">
          <span class="kv-label">Bypass</span>
          <span class="kv-val kv-val--amber">${formatM3(roof.bypassM3, 2)}</span>
        </div>
        <div class="kv-item">
          <span class="kv-label">Overflow</span>
          <span class="kv-val kv-val--amber">${formatM3(roof.overflowM3, 2)}</span>
        </div>
      </div>
    `;
  }

  private buildInspectorExplanation(roof: RoofEvaluation): string {
    const sharePct = Math.round(roof.connectableShare * 100);
    if (roof.tankCount === 0) {
      return `With <strong>0 tanks</strong> assigned, all <strong>${formatM3(roof.runoffM3, 2)}</strong> of modeled runoff from Roof ${roof.id} is uncaptured bypass.`;
    }
    if (roof.overflowM3 > 0.005) {
      return `<strong>${sharePct}%</strong> connectable routes <strong>${formatM3(roof.connectedRunoffM3, 2)}</strong> into <strong>${roof.capacityM3} m³</strong> of storage, filling tanks to <strong>${formatM3(roof.capturedM3, 2)}</strong> with <strong>${formatM3(roof.overflowM3, 2)}</strong> overflow and <strong>${formatM3(roof.bypassM3, 2)}</strong> bypass.`;
    }
    return `<strong>${sharePct}%</strong> connectable routes <strong>${formatM3(roof.connectedRunoffM3, 2)}</strong> into <strong>${roof.capacityM3} m³</strong> of storage; all connected flow is captured with <strong>${formatM3(roof.bypassM3, 2)}</strong> unconnectable bypass.`;
  }

  private renderMaps(precomputed?: ComparisonEvaluation): void {
    const comparison = precomputed ?? this.evaluateCurrent();

    this.baselineCanvas.render({
      layout: comparison.baselinePlayback,
      selectedRoofId: this.state.selectedRoofId,
      hoveredRoofId: this.state.hoveredRoofId,
      tankMoveTransition: null,
    });

    this.optimizedCanvas.render({
      layout: this.state.isOptimizedRevealed
        ? comparison.optimizedPlayback
        : comparison.baselinePlayback,
      selectedRoofId: this.state.selectedRoofId,
      hoveredRoofId: this.state.hoveredRoofId,
      tankMoveTransition: this.state.tankMoveTransition,
      dimmed: !this.state.isOptimizedRevealed,
    });
  }
}
