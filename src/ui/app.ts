import { loadFootprintGeometry, type FootprintGeometryDataset } from '../data/geometryLoader';
import { SCENARIO_DEFAULTS, SCENARIO_ROOFS, type RoofId } from '../data/scenario';
import {
  BASELINE_LAYOUT,
  analyzeShareThreshold,
  clampRainfall,
  clampShare,
  computeExclusionLoss,
  computeLayoutDeltas,
  evaluateLayout,
  formatLayoutLabel,
  isSameLayout,
  previewTankTransfer,
  reconcileAssignmentWithAvailability,
  selectBiggestRoofsBaseline,
  solveOptimalLayout,
  transferTankGroup,
  type LayoutEvaluation,
  type RoofAssumption,
  type RoofComparisonDelta,
  type RoofEvaluation,
  type TankAssignment,
  type TankRole,
  type ThresholdInsight,
} from '../model/catchment';
import {
  NeighborhoodMapCanvas,
  type ArmedMoveState,
  type DragState,
  type TankMoveTransition,
} from './mapRenderer';

interface AppState {
  rainfallMm: number;
  playbackTargetMm: number;
  userAssignment: TankAssignment;
  undoStack: TankAssignment[];
  sharesByRoof: Record<RoofId, number>;
  availableByRoof: Record<RoofId, boolean>;
  selectedRoofId: RoofId | null;
  hoveredRoofId: RoofId | null;
  hoveredTankRole: TankRole | null;
  dragState: DragState | null;
  armedMove: ArmedMoveState | null;
  tankMoveTransition: TankMoveTransition | null;
  previousLayout: LayoutEvaluation | null;
  colorBlendProgress: number;
  affectedDeltas: Record<RoofId, RoofComparisonDelta> | null;
  isPlayingStorm: boolean;
}

const ROOF_ORDER: readonly RoofId[] = ['A', 'B', 'C', 'D'];
const MOVE_ANIM_MS = 480;
const STORM_PLAY_MS = 2200;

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

export class CatchmentShiftApp {
  private readonly root: HTMLElement;
  private readonly geometry: FootprintGeometryDataset;
  private state: AppState;

  private mapCanvas!: NeighborhoodMapCanvas;
  private canvasEl!: HTMLCanvasElement;
  private animRafId: number | null = null;
  private stormRafId: number | null = null;
  private pointerDownPos: { x: number; y: number } | null = null;

  private yourValEl!: HTMLElement;
  private yourLayoutEl!: HTMLElement;
  private yourSubEl!: HTMLElement;
  private bestValEl!: HTMLElement;
  private bestLayoutEl!: HTMLElement;
  private bestSubEl!: HTMLElement;

  private findBestBtn!: HTMLButtonElement;
  private undoBtn!: HTMLButtonElement;
  private resetBtn!: HTMLButtonElement;
  private statusBannerEl!: HTMLElement;

  private playStormBtn!: HTMLButtonElement;
  private rainSlider!: HTMLInputElement;
  private rainReadoutEl!: HTMLElement;
  private preset10Btn!: HTMLButtonElement;
  private preset30Btn!: HTMLButtonElement;
  private legendCardEl!: HTMLElement;

  private roofPanelEl!: HTMLElement;
  private panelTitleEl!: HTMLElement;
  private panelMetaEl!: HTMLElement;
  private panelCloseBtn!: HTMLButtonElement;
  private flowDiagramEl!: HTMLElement;
  private shareSlider!: HTMLInputElement;
  private sharePctEl!: HTMLElement;
  private availableCheckbox!: HTMLInputElement;
  private panelMoveBtn!: HTMLButtonElement;
  private exclusionBadgeEl!: HTMLElement;
  private thresholdBoxEl!: HTMLElement;

  constructor(root: HTMLElement) {
    this.root = root;
    this.geometry = loadFootprintGeometry(SCENARIO_ROOFS);
    this.state = {
      rainfallMm: SCENARIO_DEFAULTS.rainfallMm,
      playbackTargetMm: SCENARIO_DEFAULTS.rainfallMm,
      userAssignment: { ...BASELINE_LAYOUT },
      undoStack: [],
      sharesByRoof: createInitialShares(),
      availableByRoof: createInitialAvailability(),
      selectedRoofId: null,
      hoveredRoofId: null,
      hoveredTankRole: null,
      dragState: null,
      armedMove: null,
      tankMoveTransition: null,
      previousLayout: null,
      colorBlendProgress: 1,
      affectedDeltas: null,
      isPlayingStorm: false,
    };

    this.renderShell();
    this.bindEvents();
    this.setupCanvas();
    this.updateUI();
  }

  private renderShell(): void {
    this.root.innerHTML = `
      <div class="scene-root">
        <canvas
          id="neighborhood-canvas"
          class="neighborhood-canvas"
          tabindex="0"
          aria-label="Interactive Brampton neighbourhood stormwater planning map. Drag tank groups between roofs or click a roof to inspect."
        ></canvas>

        <header class="hud-top">
          <div class="hud-card brand-card">
            <div class="brand-row">
              <h1>Catchment Shift</h1>
              <span class="brand-hint">Drag tank groups between roofs · Click a roof to inspect</span>
            </div>
            <div class="brand-meta">
              <span>Brampton footprints (area proxy) &amp; street network · Schematic building heights</span>
              <a href="${SCENARIO_DEFAULTS.dataSourceUrl}" target="_blank" rel="noreferrer noopener">City GIS data</a>
            </div>
          </div>

          <div class="hud-card score-actions-card" aria-live="polite">
            <div class="score-pair">
              <div class="score-pill">
                <span class="score-label">Your placement</span>
                <div class="score-main">
                  <span id="your-val" class="score-val"></span>
                  <span id="your-layout" class="score-layout"></span>
                </div>
                <span id="your-sub" class="score-sub"></span>
              </div>

              <div class="score-pill score-pill--best">
                <span class="score-label">Best placement</span>
                <div class="score-main">
                  <span id="best-val" class="score-val"></span>
                  <span id="best-layout" class="score-layout"></span>
                </div>
                <span id="best-sub" class="score-sub"></span>
              </div>
            </div>

            <div class="hud-buttons">
              <button type="button" id="btn-find-best" class="btn btn--primary">Find best placement</button>
              <button type="button" id="btn-undo" class="btn">Undo</button>
              <button type="button" id="btn-reset" class="btn">Reset</button>
            </div>
          </div>
        </header>

        <div id="status-banner" class="status-banner" hidden></div>

        <aside id="roof-panel" class="roof-panel" aria-label="Selected roof flow and assumptions" hidden>
          <div class="roof-panel-header">
            <div>
              <h2 id="panel-title" class="roof-panel-title"></h2>
              <div id="panel-meta" class="roof-panel-meta"></div>
            </div>
            <button type="button" id="btn-close-panel" class="close-btn" aria-label="Close roof panel">×</button>
          </div>

          <div id="flow-diagram" class="flow-diagram"></div>

          <div class="panel-controls">
            <button type="button" id="btn-panel-move" class="btn panel-move-btn" hidden></button>

            <div class="share-row">
              <label for="share-slider">Connectable share</label>
              <input id="share-slider" type="range" min="0" max="100" step="1" />
              <span id="share-pct" class="share-pct"></span>
            </div>

            <label class="availability-toggle">
              <input id="toggle-available" type="checkbox" />
              <span>Available for installation</span>
            </label>

            <div id="exclusion-badge" class="exclusion-badge" hidden></div>
          </div>

          <div id="threshold-box" class="threshold-box"></div>
        </aside>

        <footer class="hud-bottom">
          <div class="scrubber-card" aria-label="Cumulative storm scrubber">
            <button type="button" id="btn-play-storm" class="btn">Play storm</button>
            <label for="rain-slider">Cumulative rainfall</label>
            <input
              id="rain-slider"
              type="range"
              min="${SCENARIO_DEFAULTS.minRainfallMm}"
              max="${SCENARIO_DEFAULTS.maxRainfallMm}"
              step="0.5"
              value="${this.state.rainfallMm}"
            />
            <span id="rain-readout" class="rain-readout"></span>
            <button type="button" id="btn-preset-10" class="btn btn--preset">10 mm</button>
            <button type="button" id="btn-preset-30" class="btn btn--preset">30 mm</button>
          </div>

          <div id="legend-card" class="legend-card"></div>
        </footer>
      </div>
    `;

    this.canvasEl = this.root.querySelector('#neighborhood-canvas')!;
    this.yourValEl = this.root.querySelector('#your-val')!;
    this.yourLayoutEl = this.root.querySelector('#your-layout')!;
    this.yourSubEl = this.root.querySelector('#your-sub')!;
    this.bestValEl = this.root.querySelector('#best-val')!;
    this.bestLayoutEl = this.root.querySelector('#best-layout')!;
    this.bestSubEl = this.root.querySelector('#best-sub')!;

    this.findBestBtn = this.root.querySelector('#btn-find-best')!;
    this.undoBtn = this.root.querySelector('#btn-undo')!;
    this.resetBtn = this.root.querySelector('#btn-reset')!;
    this.statusBannerEl = this.root.querySelector('#status-banner')!;

    this.playStormBtn = this.root.querySelector('#btn-play-storm')!;
    this.rainSlider = this.root.querySelector('#rain-slider')!;
    this.rainReadoutEl = this.root.querySelector('#rain-readout')!;
    this.preset10Btn = this.root.querySelector('#btn-preset-10')!;
    this.preset30Btn = this.root.querySelector('#btn-preset-30')!;
    this.legendCardEl = this.root.querySelector('#legend-card')!;

    this.roofPanelEl = this.root.querySelector('#roof-panel')!;
    this.panelTitleEl = this.root.querySelector('#panel-title')!;
    this.panelMetaEl = this.root.querySelector('#panel-meta')!;
    this.panelCloseBtn = this.root.querySelector('#btn-close-panel')!;
    this.flowDiagramEl = this.root.querySelector('#flow-diagram')!;
    this.shareSlider = this.root.querySelector('#share-slider')!;
    this.sharePctEl = this.root.querySelector('#share-pct')!;
    this.availableCheckbox = this.root.querySelector('#toggle-available')!;
    this.panelMoveBtn = this.root.querySelector('#btn-panel-move')!;
    this.exclusionBadgeEl = this.root.querySelector('#exclusion-badge')!;
    this.thresholdBoxEl = this.root.querySelector('#threshold-box')!;
  }

  private setupCanvas(): void {
    this.mapCanvas = new NeighborhoodMapCanvas(this.canvasEl, this.geometry);

    const resizeObserver = new ResizeObserver(() => {
      const rect = this.canvasEl.getBoundingClientRect();
      this.mapCanvas.resize(rect.width, rect.height);
      this.renderMap();
    });
    resizeObserver.observe(this.canvasEl);

    this.canvasEl.addEventListener('pointerdown', (e) => this.handlePointerDown(e));
    window.addEventListener('pointermove', (e) => this.handlePointerMove(e));
    window.addEventListener('pointerup', (e) => this.handlePointerUp(e));

    this.canvasEl.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (this.state.armedMove) {
          this.state.armedMove = null;
          this.updateUI();
        } else if (this.state.selectedRoofId) {
          this.state.selectedRoofId = null;
          this.updateUI();
        }
        return;
      }

      const upper = e.key.toUpperCase() as RoofId;
      if (this.state.armedMove && ROOF_ORDER.includes(upper)) {
        e.preventDefault();
        if (
          this.state.availableByRoof[upper] &&
          upper !== this.state.armedMove.sourceRoofId
        ) {
          this.commitUserTransfer(this.state.armedMove.role, upper);
        }
        return;
      }

      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        const cur = this.state.selectedRoofId
          ? ROOF_ORDER.indexOf(this.state.selectedRoofId)
          : -1;
        const nextIdx =
          e.key === 'ArrowRight'
            ? (cur + 1) % ROOF_ORDER.length
            : (cur - 1 + ROOF_ORDER.length) % ROOF_ORDER.length;
        this.state.selectedRoofId = ROOF_ORDER[nextIdx];
        this.updateUI();
      }
    });
  }

  private getCanvasCoords(clientX: number, clientY: number): { x: number; y: number } {
    const rect = this.canvasEl.getBoundingClientRect();
    return { x: clientX - rect.left, y: clientY - rect.top };
  }

  private buildPreviewText(role: TankRole, targetRoofId: RoofId): string {
    const roofs = buildRoofAssumptions(
      this.state.sharesByRoof,
      this.state.availableByRoof,
    );
    const preview = previewTankTransfer(
      roofs,
      this.state.userAssignment,
      role,
      targetRoofId,
      this.state.rainfallMm,
      {
        runoffCoefficient: SCENARIO_DEFAULTS.runoffCoefficient,
        tankCapacityM3: SCENARIO_DEFAULTS.tankCapacityM3,
      },
    );
    const sign = preview.captureDeltaM3 >= 0 ? '+' : '−';
    return `${formatLayoutLabel(preview.nextAssignment)} · ${preview.nextCapturedM3.toFixed(1)} m³ (${sign}${Math.abs(preview.captureDeltaM3).toFixed(1)} m³)`;
  }

  private handlePointerDown(event: PointerEvent): void {
    const roofs = buildRoofAssumptions(
      this.state.sharesByRoof,
      this.state.availableByRoof,
    );
    const activeAssignment = reconcileAssignmentWithAvailability(
      roofs,
      this.state.userAssignment,
    );
    const hit = this.mapCanvas.hitTest(
      event.clientX,
      event.clientY,
      activeAssignment,
      activeAssignment !== null,
    );

    if (hit?.kind === 'tank') {
      const coords = this.getCanvasCoords(event.clientX, event.clientY);
      this.pointerDownPos = coords;
      this.state.dragState = {
        role: hit.role,
        sourceRoofId: hit.roofId,
        pointerX: coords.x,
        pointerY: coords.y,
        isDragging: false,
        hoverTargetRoofId: null,
        previewText: null,
      };
      this.canvasEl.setPointerCapture(event.pointerId);
      return;
    }

    this.pointerDownPos = this.getCanvasCoords(event.clientX, event.clientY);
  }

  private handlePointerMove(event: PointerEvent): void {
    const roofs = buildRoofAssumptions(
      this.state.sharesByRoof,
      this.state.availableByRoof,
    );
    const activeAssignment = reconcileAssignmentWithAvailability(
      roofs,
      this.state.userAssignment,
    );

    if (this.state.dragState && this.pointerDownPos) {
      const coords = this.getCanvasCoords(event.clientX, event.clientY);
      const dist = Math.hypot(
        coords.x - this.pointerDownPos.x,
        coords.y - this.pointerDownPos.y,
      );
      const isDragging = this.state.dragState.isDragging || dist > 5;

      let hoverTargetRoofId: RoofId | null = null;
      let previewText: string | null = null;

      if (isDragging) {
        const hit = this.mapCanvas.hitTest(event.clientX, event.clientY, null, false);
        if (
          hit?.kind === 'roof' &&
          this.state.availableByRoof[hit.roofId] &&
          hit.roofId !== this.state.dragState.sourceRoofId
        ) {
          hoverTargetRoofId = hit.roofId;
          previewText = this.buildPreviewText(this.state.dragState.role, hit.roofId);
        }
      }

      this.state.dragState = {
        ...this.state.dragState,
        pointerX: coords.x,
        pointerY: coords.y,
        isDragging,
        hoverTargetRoofId,
        previewText,
      };
      this.canvasEl.style.cursor = isDragging ? 'grabbing' : 'grab';
      this.renderMap();
      return;
    }

    // Hover feedback when armed or idle
    const hit = this.mapCanvas.hitTest(
      event.clientX,
      event.clientY,
      activeAssignment,
      activeAssignment !== null,
    );

    if (this.state.armedMove) {
      const targetRoof =
        hit?.kind === 'roof' &&
        this.state.availableByRoof[hit.roofId] &&
        hit.roofId !== this.state.armedMove.sourceRoofId
          ? hit.roofId
          : null;
      const previewText = targetRoof
        ? this.buildPreviewText(this.state.armedMove.role, targetRoof)
        : null;

      if (targetRoof !== this.state.armedMove.hoverTargetRoofId) {
        this.state.armedMove = {
          ...this.state.armedMove,
          hoverTargetRoofId: targetRoof,
          previewText,
        };
        this.canvasEl.style.cursor = targetRoof ? 'pointer' : 'default';
        this.renderMap();
      }
      return;
    }

    const nextHoverRoof = hit?.kind === 'roof' ? hit.roofId : null;
    const nextHoverTank = hit?.kind === 'tank' ? hit.role : null;

    if (
      nextHoverRoof !== this.state.hoveredRoofId ||
      nextHoverTank !== this.state.hoveredTankRole
    ) {
      this.state.hoveredRoofId = nextHoverRoof;
      this.state.hoveredTankRole = nextHoverTank;
      this.canvasEl.style.cursor = nextHoverTank
        ? 'grab'
        : nextHoverRoof
          ? 'pointer'
          : 'default';
      this.renderMap();
    }
  }

  private handlePointerUp(event: PointerEvent): void {
    if (this.state.dragState) {
      const drag = this.state.dragState;
      this.state.dragState = null;
      this.pointerDownPos = null;
      this.canvasEl.style.cursor = 'default';

      if (drag.isDragging) {
        if (drag.hoverTargetRoofId) {
          this.commitUserTransfer(drag.role, drag.hoverTargetRoofId, false);
        } else {
          this.renderMap();
        }
        return;
      }

      // Short click on a tank tray -> toggle click-to-move arming
      if (this.state.armedMove?.role === drag.role) {
        this.state.armedMove = null;
      } else {
        this.state.armedMove = {
          role: drag.role,
          sourceRoofId: drag.sourceRoofId,
          hoverTargetRoofId: null,
          previewText: null,
        };
      }
      this.updateUI();
      return;
    }

    if (!this.pointerDownPos) return;
    const start = this.pointerDownPos;
    this.pointerDownPos = null;
    const end = this.getCanvasCoords(event.clientX, event.clientY);
    if (Math.hypot(end.x - start.x, end.y - start.y) > 8) return;

    const hit = this.mapCanvas.hitTest(event.clientX, event.clientY, null, false);
    if (this.state.armedMove) {
      if (
        hit?.kind === 'roof' &&
        this.state.availableByRoof[hit.roofId] &&
        hit.roofId !== this.state.armedMove.sourceRoofId
      ) {
        this.commitUserTransfer(this.state.armedMove.role, hit.roofId, true);
      } else {
        this.state.armedMove = null;
        this.updateUI();
      }
      return;
    }

    this.state.selectedRoofId = hit?.kind === 'roof' ? hit.roofId : null;
    this.updateUI();
  }

  private bindEvents(): void {
    this.findBestBtn.addEventListener('click', () => this.applyBestPlacement());
    this.undoBtn.addEventListener('click', () => this.undoLastPlacement());
    this.resetBtn.addEventListener('click', () => this.resetAll());

    this.playStormBtn.addEventListener('click', () => this.toggleStormPlayback());
    this.rainSlider.addEventListener('input', () => {
      this.stopStormPlayback();
      const val = clampRainfall(
        Number(this.rainSlider.value),
        SCENARIO_DEFAULTS.minRainfallMm,
        SCENARIO_DEFAULTS.maxRainfallMm,
      );
      this.state.rainfallMm = val;
      if (val > 0) this.state.playbackTargetMm = val;
      this.state.affectedDeltas = null;
      this.updateUI();
    });

    this.preset10Btn.addEventListener('click', () => this.setRainfallPreset(10));
    this.preset30Btn.addEventListener('click', () => this.setRainfallPreset(30));

    this.panelCloseBtn.addEventListener('click', () => {
      this.state.selectedRoofId = null;
      this.updateUI();
    });

    this.panelMoveBtn.addEventListener('click', () => {
      const roofId = this.state.selectedRoofId;
      if (!roofId) return;
      const role: TankRole | null =
        this.state.userAssignment.primary === roofId
          ? 'primary'
          : this.state.userAssignment.secondary === roofId
            ? 'secondary'
            : null;
      if (!role) return;
      this.state.armedMove = {
        role,
        sourceRoofId: roofId,
        hoverTargetRoofId: null,
        previewText: null,
      };
      this.updateUI();
    });

    this.shareSlider.addEventListener('input', () => {
      if (!this.state.selectedRoofId) return;
      this.stopAnimations();
      this.state.sharesByRoof = {
        ...this.state.sharesByRoof,
        [this.state.selectedRoofId]: clampShare(Number(this.shareSlider.value) / 100),
      };
      this.state.affectedDeltas = null;
      this.updateUI();
    });

    this.availableCheckbox.addEventListener('change', () => {
      if (!this.state.selectedRoofId) return;
      this.stopAnimations();
      this.state.availableByRoof = {
        ...this.state.availableByRoof,
        [this.state.selectedRoofId]: this.availableCheckbox.checked,
      };
      const roofs = buildRoofAssumptions(
        this.state.sharesByRoof,
        this.state.availableByRoof,
      );
      const reconciled = reconcileAssignmentWithAvailability(
        roofs,
        this.state.userAssignment,
      );
      if (reconciled && !isSameLayout(reconciled, this.state.userAssignment)) {
        this.state.undoStack = [...this.state.undoStack, this.state.userAssignment];
        this.state.userAssignment = reconciled;
      }
      this.state.armedMove = null;
      this.state.affectedDeltas = null;
      this.updateUI();
    });
  }

  private setRainfallPreset(mm: number): void {
    this.stopStormPlayback();
    this.state.rainfallMm = mm;
    this.state.playbackTargetMm = mm;
    this.state.affectedDeltas = null;
    this.updateUI();
  }

  private stopAnimations(): void {
    if (this.animRafId !== null) {
      cancelAnimationFrame(this.animRafId);
      this.animRafId = null;
    }
    this.state.tankMoveTransition = null;
    this.state.colorBlendProgress = 1;
  }

  private stopStormPlayback(): void {
    if (this.stormRafId !== null) {
      cancelAnimationFrame(this.stormRafId);
      this.stormRafId = null;
    }
    this.state.isPlayingStorm = false;
  }

  private toggleStormPlayback(): void {
    if (this.state.isPlayingStorm) {
      this.stopStormPlayback();
      this.updateUI();
      return;
    }

    const target =
      this.state.rainfallMm > 0 ? this.state.rainfallMm : this.state.playbackTargetMm || 10;
    this.state.playbackTargetMm = target;
    this.state.isPlayingStorm = true;
    this.state.rainfallMm = 0;
    this.state.affectedDeltas = null;
    this.updateUI();

    const start = performance.now();
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / STORM_PLAY_MS);
      this.state.rainfallMm = target * p;
      this.updateUI();

      if (p < 1) {
        this.stormRafId = requestAnimationFrame(tick);
      } else {
        this.stormRafId = null;
        this.state.isPlayingStorm = false;
        this.state.rainfallMm = target;
        this.updateUI();
      }
    };
    this.stormRafId = requestAnimationFrame(tick);
  }

  private commitUserTransfer(
    role: TankRole,
    targetRoofId: RoofId,
    animateTankGlide = true,
  ): void {
    const prevAssignment = this.state.userAssignment;
    const nextAssignment = transferTankGroup(prevAssignment, role, targetRoofId);
    this.state.armedMove = null;
    if (isSameLayout(prevAssignment, nextAssignment)) {
      this.updateUI();
      return;
    }

    this.applyAssignmentChange(nextAssignment, animateTankGlide);
  }

  private applyBestPlacement(): void {
    const roofs = buildRoofAssumptions(
      this.state.sharesByRoof,
      this.state.availableByRoof,
    );
    const baseline = selectBiggestRoofsBaseline(roofs);
    const best = solveOptimalLayout(
      roofs,
      this.state.rainfallMm,
      {
        runoffCoefficient: SCENARIO_DEFAULTS.runoffCoefficient,
        tankCapacityM3: SCENARIO_DEFAULTS.tankCapacityM3,
      },
      baseline ?? undefined,
    );
    if (!best) return;

    this.state.armedMove = null;
    if (isSameLayout(this.state.userAssignment, best.assignment)) {
      this.updateUI();
      return;
    }

    this.applyAssignmentChange(best.assignment, true);
  }

  private undoLastPlacement(): void {
    if (this.state.undoStack.length === 0) return;
    const prev = this.state.undoStack[this.state.undoStack.length - 1];
    this.state.undoStack = this.state.undoStack.slice(0, -1);

    const roofs = buildRoofAssumptions(
      this.state.sharesByRoof,
      this.state.availableByRoof,
    );
    const safeTarget = reconcileAssignmentWithAvailability(roofs, prev);
    if (!safeTarget) {
      this.updateUI();
      return;
    }

    this.state.armedMove = null;
    this.applyAssignmentChange(safeTarget, true, false);
  }

  private applyAssignmentChange(
    nextAssignment: TankAssignment,
    animateTankGlide: boolean,
    pushUndo = true,
  ): void {
    this.stopAnimations();
    const roofs = buildRoofAssumptions(
      this.state.sharesByRoof,
      this.state.availableByRoof,
    );
    const params = {
      runoffCoefficient: SCENARIO_DEFAULTS.runoffCoefficient,
      tankCapacityM3: SCENARIO_DEFAULTS.tankCapacityM3,
    };

    const prevAssignment = this.state.userAssignment;
    const prevEval = evaluateLayout(roofs, prevAssignment, this.state.rainfallMm, params);
    const nextEval = evaluateLayout(roofs, nextAssignment, this.state.rainfallMm, params);
    const deltas = computeLayoutDeltas(prevEval, nextEval);

    if (pushUndo) {
      this.state.undoStack = [...this.state.undoStack.slice(-19), prevAssignment];
    }

    this.state.userAssignment = nextAssignment;
    this.state.previousLayout = prevEval;
    this.state.colorBlendProgress = 0;
    this.state.affectedDeltas = deltas.byRoof;
    this.state.tankMoveTransition = animateTankGlide
      ? { from: prevAssignment, to: nextAssignment, progress: 0 }
      : null;

    this.updateUI();

    const start = performance.now();
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / MOVE_ANIM_MS);
      this.state.colorBlendProgress = p;
      if (animateTankGlide) {
        this.state.tankMoveTransition = {
          from: prevAssignment,
          to: nextAssignment,
          progress: p,
        };
      }
      this.renderMap();

      if (p < 1) {
        this.animRafId = requestAnimationFrame(tick);
      } else {
        this.animRafId = null;
        this.state.tankMoveTransition = null;
        this.state.previousLayout = null;
        this.state.colorBlendProgress = 1;
        this.renderMap();
      }
    };
    this.animRafId = requestAnimationFrame(tick);
  }

  private resetAll(): void {
    this.stopAnimations();
    this.stopStormPlayback();
    this.state = {
      rainfallMm: SCENARIO_DEFAULTS.rainfallMm,
      playbackTargetMm: SCENARIO_DEFAULTS.rainfallMm,
      userAssignment: { ...BASELINE_LAYOUT },
      undoStack: [],
      sharesByRoof: createInitialShares(),
      availableByRoof: createInitialAvailability(),
      selectedRoofId: null,
      hoveredRoofId: null,
      hoveredTankRole: null,
      dragState: null,
      armedMove: null,
      tankMoveTransition: null,
      previousLayout: null,
      colorBlendProgress: 1,
      affectedDeltas: null,
      isPlayingStorm: false,
    };
    this.updateUI();
  }

  private updateUI(): void {
    const roofs = buildRoofAssumptions(
      this.state.sharesByRoof,
      this.state.availableByRoof,
    );
    const params = {
      runoffCoefficient: SCENARIO_DEFAULTS.runoffCoefficient,
      tankCapacityM3: SCENARIO_DEFAULTS.tankCapacityM3,
    };

    const baselineAssignment = selectBiggestRoofsBaseline(roofs);
    const bestEval = solveOptimalLayout(
      roofs,
      this.state.rainfallMm,
      params,
      baselineAssignment ?? undefined,
    );
    const activeUserAssignment = reconcileAssignmentWithAvailability(
      roofs,
      this.state.userAssignment,
    );
    const hasValidPlan = activeUserAssignment !== null && bestEval !== null;

    if (activeUserAssignment && !isSameLayout(activeUserAssignment, this.state.userAssignment)) {
      this.state.userAssignment = activeUserAssignment;
    }

    const userEval = evaluateLayout(
      roofs,
      activeUserAssignment,
      this.state.rainfallMm,
      params,
    );

    // Scores
    if (!hasValidPlan || !bestEval) {
      this.yourValEl.textContent = '—';
      this.yourLayoutEl.textContent = 'Need ≥2 sites';
      this.yourSubEl.textContent = 'Re-enable a roof';

      this.bestValEl.textContent = '—';
      this.bestLayoutEl.textContent = 'Need ≥2 sites';
      this.bestSubEl.textContent = '0 available plans';
    } else {
      this.yourValEl.textContent = `${userEval.totalCapturedM3.toFixed(1)} m³`;
      this.yourLayoutEl.textContent = formatLayoutLabel(userEval.assignment);
      this.yourSubEl.textContent =
        userEval.unusedCapacityM3 <= 0.05
          ? 'All 3 tanks full'
          : `${userEval.unusedCapacityM3.toFixed(1)} m³ unused`;

      this.bestValEl.textContent = `${bestEval.totalCapturedM3.toFixed(1)} m³`;
      this.bestLayoutEl.textContent = formatLayoutLabel(bestEval.assignment);
      const gap = bestEval.totalCapturedM3 - userEval.totalCapturedM3;
      this.bestSubEl.textContent =
        Math.abs(gap) <= 0.05
          ? isSameLayout(userEval.assignment, bestEval.assignment)
            ? 'Your plan matches best'
            : 'Same capture (tie)'
          : `+${gap.toFixed(1)} m³ over yours`;
    }

    // Buttons
    this.findBestBtn.disabled =
      !hasValidPlan || (bestEval !== null && isSameLayout(userEval.assignment, bestEval.assignment));
    this.undoBtn.disabled = this.state.undoStack.length === 0;

    // Status banner (armed move or insufficient sites)
    if (!hasValidPlan) {
      this.statusBannerEl.hidden = false;
      this.statusBannerEl.className = 'status-banner status-banner--warn';
      this.statusBannerEl.innerHTML = `<span>A three-tank plan needs at least two available roofs. Click an excluded roof to re-enable it.</span>`;
    } else if (this.state.armedMove) {
      const qty = this.state.armedMove.role === 'primary' ? '2×40 m³' : '1×40 m³';
      this.statusBannerEl.hidden = false;
      this.statusBannerEl.className = 'status-banner';
      this.statusBannerEl.innerHTML = `
        <span>Moving ${qty} group from Roof ${this.state.armedMove.sourceRoofId} — click any highlighted roof (or press A–D)</span>
        <button type="button" id="btn-cancel-move">Cancel</button>
      `;
      this.statusBannerEl
        .querySelector('#btn-cancel-move')
        ?.addEventListener('click', () => {
          this.state.armedMove = null;
          this.updateUI();
        });
    } else {
      this.statusBannerEl.hidden = true;
    }

    // Scrubber & Legend
    this.playStormBtn.textContent = this.state.isPlayingStorm ? 'Pause' : 'Play storm';
    this.rainSlider.value = String(this.state.rainfallMm);
    this.rainReadoutEl.textContent = `${this.state.rainfallMm.toFixed(1).replace(/\.0$/, '')} mm`;
    this.preset10Btn.classList.toggle('btn--preset-active', Math.abs(this.state.rainfallMm - 10) < 0.05);
    this.preset30Btn.classList.toggle('btn--preset-active', Math.abs(this.state.rainfallMm - 30) < 0.05);

    const maxRoofRunoffM3 = Math.max(
      1,
      ...Object.values(userEval.roofs).map((r) => r.runoffM3),
    );
    this.legendCardEl.innerHTML = `
      <div class="legend-swatch-row">
        <span><span class="swatch" style="background:#1d4ed8"></span>Captured</span>
        <span><span class="swatch" style="background:#d97706"></span>Overflow / uncaptured</span>
      </div>
      <div class="legend-ramp-wrap">
        <span class="legend-ramp" aria-hidden="true"></span>
        <div class="legend-ticks">
          <span>0 m³ uncap.</span>
          <span>${maxRoofRunoffM3.toFixed(0)} m³</span>
        </div>
      </div>
    `;

    this.updateRoofPanel(roofs, userEval, hasValidPlan);
    this.renderMap(userEval, maxRoofRunoffM3, hasValidPlan);
  }

  private updateRoofPanel(
    roofs: readonly RoofAssumption[],
    userEval: LayoutEvaluation,
    hasValidPlan: boolean,
  ): void {
    const roofId = this.state.selectedRoofId;
    if (!roofId) {
      this.roofPanelEl.hidden = true;
      return;
    }

    this.roofPanelEl.hidden = false;
    const config = SCENARIO_ROOFS.find((r) => r.id === roofId)!;
    const roofEval: RoofEvaluation = userEval.roofs[roofId];
    const isAvailable = this.state.availableByRoof[roofId];
    const sharePct = Math.round(this.state.sharesByRoof[roofId] * 100);

    this.panelTitleEl.textContent = `Roof ${roofId}`;
    this.panelMetaEl.textContent = `ID ${config.objectId} · ${config.areaM2.toLocaleString()} m² · ~${config.schematicHeightM.toFixed(1)} m schematic`;

    this.shareSlider.value = String(sharePct);
    this.sharePctEl.textContent = `${sharePct}%`;
    this.availableCheckbox.checked = isAvailable;

    // Move button inside panel for keyboard accessibility
    if (hasValidPlan && roofEval.tankCount > 0) {
      this.panelMoveBtn.hidden = false;
      this.panelMoveBtn.textContent =
        roofEval.tankCount === 2
          ? `Move 2×40 m³ group from ${roofId}…`
          : `Move 1×40 m³ group from ${roofId}…`;
    } else {
      this.panelMoveBtn.hidden = true;
    }

    if (!isAvailable && hasValidPlan) {
      const lossInfo = computeExclusionLoss(roofs, roofId, this.state.rainfallMm, {
        runoffCoefficient: SCENARIO_DEFAULTS.runoffCoefficient,
        tankCapacityM3: SCENARIO_DEFAULTS.tankCapacityM3,
      });
      if (lossInfo && lossInfo.lossM3 > 0.05) {
        this.exclusionBadgeEl.hidden = false;
        this.exclusionBadgeEl.textContent = `${lossInfo.lossM3.toFixed(1)} m³ less best capture than with ${roofId} available`;
      } else {
        this.exclusionBadgeEl.hidden = false;
        this.exclusionBadgeEl.textContent = `Excluded from installation`;
      }
    } else {
      this.exclusionBadgeEl.hidden = true;
    }

    // Proportional flow diagram
    const total = roofEval.runoffM3;
    const capPct = total > 0 ? (roofEval.capturedM3 / total) * 100 : 0;
    const bypPct = total > 0 ? (roofEval.bypassM3 / total) * 100 : 0;
    const ovfPct = total > 0 ? (roofEval.overflowM3 / total) * 100 : 0;

    this.flowDiagramEl.innerHTML = `
      <div class="flow-header">
        <span>Your plan · ${roofEval.tankCount} ${roofEval.tankCount === 1 ? 'tank' : 'tanks'}</span>
        <strong>${total.toFixed(2)} m³ runoff</strong>
      </div>
      <div class="flow-bar">
        <div class="flow-seg-captured" style="width:${capPct.toFixed(2)}%"></div>
        <div class="flow-seg-bypass" style="width:${bypPct.toFixed(2)}%"></div>
        <div class="flow-seg-overflow" style="width:${ovfPct.toFixed(2)}%"></div>
      </div>
      <div class="flow-legend">
        <span><span class="swatch" style="background:var(--blue)"></span>Captured <strong>${roofEval.capturedM3.toFixed(2)} m³</strong></span>
        <span><span class="swatch" style="background:var(--amber)"></span>Bypass <strong>${roofEval.bypassM3.toFixed(2)} m³</strong></span>
        <span><span class="swatch" style="background:var(--amber-dark)"></span>Overflow <strong>${roofEval.overflowM3.toFixed(2)} m³</strong></span>
      </div>
    `;

    const threshold = analyzeShareThreshold(roofs, roofId, this.state.rainfallMm, {
      runoffCoefficient: SCENARIO_DEFAULTS.runoffCoefficient,
      tankCapacityM3: SCENARIO_DEFAULTS.tankCapacityM3,
    });
    this.thresholdBoxEl.innerHTML = this.renderThresholdCopy(threshold);
  }

  private renderThresholdCopy(insight: ThresholdInsight): string {
    if (insight.kind === 'insufficient_sites') {
      return `Mark at least two roofs available for installation to evaluate placement switches.`;
    }
    if (insight.kind === 'unavailable') {
      return insight.lossIfExcludedM3 > 0.05
        ? `Roof ${insight.roofId} is unavailable: <strong>${insight.lossIfExcludedM3.toFixed(1)} m³ less</strong> best capture than with ${insight.roofId} available.`
        : `Roof ${insight.roofId} is unavailable. No capture loss at this storm depth.`;
    }
    if (insight.kind === 'no_switch') {
      return `No solver switch across 0–100% share at this rainfall (stays <strong>${formatLayoutLabel(insight.currentAssignment)}</strong>).`;
    }
    if (insight.belowTankCount === 1 && insight.aboveTankCount === 2) {
      return `<strong>Near this switch:</strong> the second tank goes to ${insight.secondTankTargetBelow} at ${insight.belowMaxPct}% and to ${insight.roofId} at ${insight.aboveMinPct}%.`;
    }
    return `<strong>Near this switch:</strong> ${formatLayoutLabel(insight.belowAssignment)} applies at ${insight.belowMaxPct}% and ${formatLayoutLabel(insight.aboveAssignment)} at ${insight.aboveMinPct}%.`;
  }

  private renderMap(
    preUserEval?: LayoutEvaluation,
    preMaxRunoff?: number,
    preHasValid?: boolean,
  ): void {
    const roofs = buildRoofAssumptions(
      this.state.sharesByRoof,
      this.state.availableByRoof,
    );
    const activeAssignment = reconcileAssignmentWithAvailability(
      roofs,
      this.state.userAssignment,
    );
    const hasValidPlan = preHasValid ?? activeAssignment !== null;
    const userEval =
      preUserEval ??
      evaluateLayout(roofs, activeAssignment, this.state.rainfallMm, {
        runoffCoefficient: SCENARIO_DEFAULTS.runoffCoefficient,
        tankCapacityM3: SCENARIO_DEFAULTS.tankCapacityM3,
      });
    const maxRoofRunoffM3 =
      preMaxRunoff ??
      Math.max(1, ...Object.values(userEval.roofs).map((r) => r.runoffM3));

    this.mapCanvas.render({
      layout: userEval,
      previousLayout: this.state.previousLayout,
      colorBlendProgress: this.state.colorBlendProgress,
      maxRoofRunoffM3,
      hasValidPlan,
      selectedRoofId: this.state.selectedRoofId,
      hoveredRoofId: this.state.hoveredRoofId,
      hoveredTankRole: this.state.hoveredTankRole,
      dragState: this.state.dragState,
      armedMove: this.state.armedMove,
      tankMoveTransition: this.state.tankMoveTransition,
      affectedDeltas: this.state.affectedDeltas,
    });
  }
}
