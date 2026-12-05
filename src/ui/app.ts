import { loadFootprintGeometry, type FootprintGeometryDataset } from '../data/geometryLoader';
import { RAINFALL_DATASETS, type RainfallPeriodId } from '../data/rainfall';
import { SCENARIO_ROOFS, type RoofId } from '../data/scenario';
import {
  BASELINE_LAYOUT,
  isSameLayout,
  previewTankTransfer,
  reconcileAssignmentWithAvailability,
  selectBiggestRoofsBaseline,
  transferTankGroup,
  type RoofAssumption,
  type TankAssignment,
  type TankRole,
} from '../model/catchment';
import {
  CONTROL_CATALOG,
  RAIN_GARDEN_SPEC,
  createDefaultSiteConfigs,
  findRoofBReuseThreshold,
  formatPlanLabel,
  optimizeMixedRetrofit,
  simulateNetwork,
  tankAssignmentToPlan,
  type ControlOptionId,
  type DrainagePointId,
  type RetrofitPlan,
  type RouteFlowRecord,
  type SimulationSummary,
  type SiteConfig,
} from '../model/network';
import {
  DrainageNeighborhoodCanvas,
  type ArmedMoveState,
  type DragState,
  type MapClickHit,
  type TankMoveTransition,
} from './mapRenderer';

type WorkflowStep = 'trace' | 'build' | 'replay';
type PlanMode = 'teaching_3tank' | 'mixed_budget';

type InspectorSelection =
  | { readonly kind: 'roof'; readonly roofId: RoofId }
  | { readonly kind: 'outlet'; readonly outletId: DrainagePointId }
  | { readonly kind: 'route'; readonly route: RouteFlowRecord }
  | { readonly kind: 'paved' }
  | { readonly kind: 'garden' }
  | null;

interface AppState {
  step: WorkflowStep;
  planMode: PlanMode;
  sites: Record<RoofId, SiteConfig>;
  gardenAvailable: boolean;
  budgetUsd: number;

  // Teaching 3-tank mode state
  userAssignment: TankAssignment;
  undoStack: TankAssignment[];

  // Mixed retrofit plan state
  mixedPlan: RetrofitPlan;

  // Storm & replay state
  traceRainfallMm: number;
  replayDatasetId: RainfallPeriodId;
  replayStepIndex: number;
  isPlayingReplay: boolean;
  pausedBeforeStorm2: boolean;

  // Map interaction state
  selectedOutletId: DrainagePointId;
  selection: InspectorSelection;
  hoveredRoofId: RoofId | null;
  hoverTooltip: { readonly canvasSide: 'left' | 'right'; readonly x: number; readonly y: number; readonly text: string } | null;
  dragState: DragState | null;
  armedMove: ArmedMoveState | null;
  tankMoveTransition: TankMoveTransition | null;
}

const ROOF_ORDER: readonly RoofId[] = ['A', 'B', 'C', 'D'];

export class CatchmentShiftApp {
  private readonly root: HTMLElement;
  private readonly geometry: FootprintGeometryDataset;
  private state: AppState;

  private leftCanvas!: DrainageNeighborhoodCanvas;
  private rightCanvas!: DrainageNeighborhoodCanvas;
  private leftCanvasEl!: HTMLCanvasElement;
  private rightCanvasEl!: HTMLCanvasElement;
  private resizeObserver!: ResizeObserver;

  private replayTimerId: number | null = null;
  private moveRafId: number | null = null;
  private pointerDownPos: { x: number; y: number } | null = null;

  private stepBtns: Record<WorkflowStep, HTMLButtonElement> = {} as Record<
    WorkflowStep,
    HTMLButtonElement
  >;
  private toolbarEl!: HTMLElement;
  private mapsRowEl!: HTMLElement;
  private rightCardEl!: HTMLElement;
  private leftHeadEl!: HTMLElement;
  private rightHeadEl!: HTMLElement;
  private drawerEl!: HTMLElement;
  private bottomStripEl!: HTMLElement;

  constructor(root: HTMLElement) {
    this.root = root;
    this.geometry = loadFootprintGeometry(SCENARIO_ROOFS);
    const defaultSites = createDefaultSiteConfigs();

    this.state = {
      step: 'trace',
      planMode: 'teaching_3tank',
      sites: defaultSites,
      gardenAvailable: true,
      budgetUsd: 130000,
      userAssignment: { ...BASELINE_LAYOUT },
      undoStack: [],
      mixedPlan: {
        controls: { A: 'none', B: 'cistern_40', C: 'cistern_40', D: 'none' },
        installRainGarden: true,
      },
      traceRainfallMm: 10,
      replayDatasetId: 'two_storm_teaching',
      replayStepIndex: 0,
      isPlayingReplay: false,
      pausedBeforeStorm2: false,
      selectedOutletId: 'CB-61879',
      selection: null,
      hoveredRoofId: null,
      hoverTooltip: null,
      dragState: null,
      armedMove: null,
      tankMoveTransition: null,
    };

    this.renderShell();
    this.setupCanvases();
    this.bindEvents();
    this.startRoutePulse();
    this.updateUI();
  }

  private renderShell(): void {
    this.root.innerHTML = `
      <div class="app-shell">
        <header class="top-header">
          <div class="brand-group">
            <h1>Catchment Shift</h1>
            <span class="brand-tag">Brampton block stormwater retrofit planner</span>
          </div>

          <nav class="step-nav" aria-label="Planning workflow">
            <button type="button" class="step-btn" data-step="trace">1. Trace runoff</button>
            <button type="button" class="step-btn" data-step="build">2. Build a plan</button>
            <button type="button" class="step-btn" data-step="replay">3. Replay storms</button>
          </nav>

          <div class="evidence-legend">
            <span class="ev-item"><span class="ev-line"></span>Mapped asset</span>
            <span class="ev-item"><span class="ev-line ev-line--dashed"></span>Terrain-inferred</span>
            <span class="ev-item"><span class="ev-line ev-line--dotted"></span>Assumed connection</span>
            <a href="https://services3.arcgis.com/rl7ACuZkiFsmDA2g/arcgis/rest/services" target="_blank" rel="noreferrer noopener">Brampton GIS</a>
          </div>
        </header>

        <section id="step-toolbar" class="step-toolbar" aria-live="polite"></section>

        <main class="workspace">
          <div id="maps-row" class="maps-row">
            <article id="left-card" class="map-card">
              <div id="left-head" class="map-card-head"></div>
              <div class="canvas-wrap">
                <canvas id="canvas-left" class="map-canvas" tabindex="0" aria-label="Primary drainage map"></canvas>
              </div>
            </article>

            <article id="right-card" class="map-card" hidden>
              <div id="right-head" class="map-card-head"></div>
              <div class="canvas-wrap">
                <canvas id="canvas-right" class="map-canvas" tabindex="0" aria-label="Comparison retrofit map"></canvas>
              </div>
            </article>
          </div>

          <aside id="inspector-drawer" class="inspector-drawer" aria-label="Site and route inspector" hidden></aside>
        </main>

        <footer id="bottom-strip" class="bottom-strip"></footer>
      </div>
    `;

    for (const step of ['trace', 'build', 'replay'] as const) {
      this.stepBtns[step] = this.root.querySelector(`.step-btn[data-step="${step}"]`)!;
    }
    this.toolbarEl = this.root.querySelector('#step-toolbar')!;
    this.mapsRowEl = this.root.querySelector('#maps-row')!;
    this.rightCardEl = this.root.querySelector('#right-card')!;
    this.leftHeadEl = this.root.querySelector('#left-head')!;
    this.rightHeadEl = this.root.querySelector('#right-head')!;
    this.leftCanvasEl = this.root.querySelector('#canvas-left')!;
    this.rightCanvasEl = this.root.querySelector('#canvas-right')!;
    this.drawerEl = this.root.querySelector('#inspector-drawer')!;
    this.bottomStripEl = this.root.querySelector('#bottom-strip')!;
  }

  private setupCanvases(): void {
    this.leftCanvas = new DrainageNeighborhoodCanvas(this.leftCanvasEl, this.geometry);
    this.rightCanvas = new DrainageNeighborhoodCanvas(this.rightCanvasEl, this.geometry);

    const resizeAll = () => {
      const lr = this.leftCanvasEl.parentElement!.getBoundingClientRect();
      this.leftCanvas.resize(lr.width, lr.height);
      if (!this.rightCardEl.hidden) {
        const rr = this.rightCanvasEl.parentElement!.getBoundingClientRect();
        this.rightCanvas.resize(rr.width, rr.height);
      }
      this.renderMaps();
    };

    this.resizeObserver = new ResizeObserver(resizeAll);
    this.resizeObserver.observe(this.leftCanvasEl.parentElement!);
    this.resizeObserver.observe(this.rightCanvasEl.parentElement!);

    this.attachCanvasHandlers(this.leftCanvasEl, this.leftCanvas, false);
    this.attachCanvasHandlers(this.rightCanvasEl, this.rightCanvas, true);
  }

  private attachCanvasHandlers(
    canvasEl: HTMLCanvasElement,
    renderer: DrainageNeighborhoodCanvas,
    isInteractivePlanCanvas: boolean,
  ): void {
    canvasEl.addEventListener('pointerdown', (e) => {
      const draggable = this.getDraggableAssignmentFor(isInteractivePlanCanvas);
      const hit = renderer.hitTest(e.clientX, e.clientY, draggable);
      const rect = canvasEl.getBoundingClientRect();
      const coords = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      this.pointerDownPos = coords;

      if (hit?.kind === 'tank' && draggable) {
        this.state.dragState = {
          role: hit.role,
          sourceRoofId: hit.roofId,
          pointerX: coords.x,
          pointerY: coords.y,
          isDragging: false,
          hoverTargetRoofId: null,
          previewText: null,
        };
        canvasEl.setPointerCapture(e.pointerId);
      }
    });

    canvasEl.addEventListener('pointermove', (e) => {
      const draggable = this.getDraggableAssignmentFor(isInteractivePlanCanvas);
      const rect = canvasEl.getBoundingClientRect();
      const coords = { x: e.clientX - rect.left, y: e.clientY - rect.top };

      if (this.state.dragState && this.pointerDownPos && isInteractivePlanCanvas) {
        const dist = Math.hypot(
          coords.x - this.pointerDownPos.x,
          coords.y - this.pointerDownPos.y,
        );
        const isDragging = this.state.dragState.isDragging || dist > 5;
        let hoverTarget: RoofId | null = null;
        let previewText: string | null = null;

        if (isDragging) {
          const hit = renderer.hitTest(e.clientX, e.clientY, null);
          if (
            hit?.kind === 'roof' &&
            this.state.sites[hit.roofId].available &&
            hit.roofId !== this.state.dragState.sourceRoofId
          ) {
            hoverTarget = hit.roofId;
            previewText = this.buildDragPreview(this.state.dragState.role, hit.roofId);
          }
        }
        this.state.dragState = {
          ...this.state.dragState,
          pointerX: coords.x,
          pointerY: coords.y,
          isDragging,
          hoverTargetRoofId: hoverTarget,
          previewText,
        };
        canvasEl.style.cursor = isDragging ? 'grabbing' : 'grab';
        this.renderMaps();
        return;
      }

      const hit = renderer.hitTest(e.clientX, e.clientY, draggable);
      if (this.state.armedMove && isInteractivePlanCanvas) {
        const target =
          hit?.kind === 'roof' &&
          this.state.sites[hit.roofId].available &&
          hit.roofId !== this.state.armedMove.sourceRoofId
            ? hit.roofId
            : null;
        const previewText = target
          ? this.buildDragPreview(this.state.armedMove.role, target)
          : null;
        if (target !== this.state.armedMove.hoverTargetRoofId) {
          this.state.armedMove = {
            ...this.state.armedMove,
            hoverTargetRoofId: target,
            previewText,
          };
          canvasEl.style.cursor = target ? 'pointer' : 'default';
          this.renderMaps();
        }
        return;
      }

      const hoverRoof = hit?.kind === 'roof' ? hit.roofId : null;
      const tip = this.buildHoverTooltip(
        isInteractivePlanCanvas ? 'right' : 'left',
        coords.x,
        coords.y,
        hit,
      );
      const tipChanged =
        tip?.text !== this.state.hoverTooltip?.text ||
        tip?.canvasSide !== this.state.hoverTooltip?.canvasSide;
      if (hoverRoof !== this.state.hoveredRoofId || tipChanged || (tip && this.state.hoverTooltip)) {
        this.state.hoveredRoofId = hoverRoof;
        this.state.hoverTooltip = tip;
        this.renderMaps();
      }
      canvasEl.style.cursor = hit?.kind === 'tank' ? 'grab' : hit ? 'pointer' : 'default';
    });

    canvasEl.addEventListener('mouseleave', () => {
      if (this.state.hoverTooltip || this.state.hoveredRoofId) {
        this.state.hoverTooltip = null;
        this.state.hoveredRoofId = null;
        this.renderMaps();
      }
    });

    canvasEl.addEventListener('pointerup', (e) => {
      if (this.state.dragState) {
        const drag = this.state.dragState;
        this.state.dragState = null;
        this.pointerDownPos = null;
        canvasEl.style.cursor = 'default';

        if (drag.isDragging) {
          if (drag.hoverTargetRoofId) {
            this.commitUserTankMove(drag.role, drag.hoverTargetRoofId, false);
          } else {
            this.renderMaps();
          }
          return;
        }

        // Short click on tank tray arms click-to-move
        this.state.armedMove =
          this.state.armedMove?.role === drag.role
            ? null
            : {
                role: drag.role,
                sourceRoofId: drag.sourceRoofId,
                hoverTargetRoofId: null,
                previewText: null,
              };
        this.updateUI();
        return;
      }

      if (!this.pointerDownPos) return;
      const start = this.pointerDownPos;
      this.pointerDownPos = null;
      const rect = canvasEl.getBoundingClientRect();
      if (Math.hypot(e.clientX - rect.left - start.x, e.clientY - rect.top - start.y) > 8) return;

      const hit = renderer.hitTest(e.clientX, e.clientY, null);
      if (this.state.armedMove && isInteractivePlanCanvas) {
        if (
          hit?.kind === 'roof' &&
          this.state.sites[hit.roofId].available &&
          hit.roofId !== this.state.armedMove.sourceRoofId
        ) {
          this.commitUserTankMove(this.state.armedMove.role, hit.roofId, true);
        } else {
          this.state.armedMove = null;
          this.updateUI();
        }
        return;
      }

      this.handleMapSelectionHit(hit);
    });

    canvasEl.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (this.state.armedMove) {
          this.state.armedMove = null;
          this.updateUI();
        } else if (this.state.selection) {
          this.state.selection = null;
          this.updateUI();
        }
        return;
      }
      const upper = e.key.toUpperCase() as RoofId;
      if (this.state.armedMove && ROOF_ORDER.includes(upper)) {
        e.preventDefault();
        if (this.state.sites[upper].available && upper !== this.state.armedMove.sourceRoofId) {
          this.commitUserTankMove(this.state.armedMove.role, upper, true);
        }
      }
    });
  }

  private handleMapSelectionHit(hit: MapClickHit): void {
    if (!hit) {
      this.state.selection = null;
      this.updateUI();
      return;
    }
    if (hit.kind === 'outlet') {
      this.state.selectedOutletId = hit.outletId;
      this.state.selection = { kind: 'outlet', outletId: hit.outletId };
    } else if (hit.kind === 'roof') {
      this.state.selection = { kind: 'roof', roofId: hit.roofId };
    } else if (hit.kind === 'paved') {
      this.state.selection = { kind: 'paved' };
    } else if (hit.kind === 'garden') {
      this.state.selection = { kind: 'garden' };
    } else if (hit.kind === 'route') {
      this.state.selection = { kind: 'route', route: hit.route };
    }
    this.updateUI();
  }

  private bindEvents(): void {
    for (const step of ['trace', 'build', 'replay'] as const) {
      this.stepBtns[step].addEventListener('click', () => {
        this.stopReplayTimer();
        this.state.step = step;
        this.state.armedMove = null;
        if (step === 'build' && this.state.selection?.kind === 'outlet') {
          this.state.selection = null;
        }
        if (step === 'replay') {
          this.state.replayStepIndex = 0;
          this.state.pausedBeforeStorm2 = false;
        }
        this.updateUI();
        requestAnimationFrame(() => {
          const lr = this.leftCanvasEl.parentElement!.getBoundingClientRect();
          this.leftCanvas.resize(lr.width, lr.height);
          if (!this.rightCardEl.hidden) {
            const rr = this.rightCanvasEl.parentElement!.getBoundingClientRect();
            this.rightCanvas.resize(rr.width, rr.height);
          }
          this.renderMaps();
        });
      });
    }
  }

  private startRoutePulse(): void {
    const tick = () => {
      if (this.state.step === 'trace' || this.state.step === 'replay') {
        this.renderMaps();
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  private buildHoverTooltip(
    canvasSide: 'left' | 'right',
    x: number,
    y: number,
    hit: MapClickHit,
  ): { readonly canvasSide: 'left' | 'right'; readonly x: number; readonly y: number; readonly text: string } | null {
    if (!hit) return null;
    const active = this.getCurrentActivePlans();
    const ds =
      this.state.step === 'trace'
        ? {
            ...RAINFALL_DATASETS.two_storm_teaching,
            steps: [{ index: 0, label: `${this.state.traceRainfallMm} mm`, phase: 'storm1' as const, rainfallMm: this.state.traceRainfallMm, dryDays: 0 }],
          }
        : RAINFALL_DATASETS[active.datasetId];
    const plan = canvasSide === 'left' ? active.leftPlan : active.rightPlan;
    const sim = simulateNetwork(this.state.sites, plan, ds, this.state.gardenAvailable);
    const stepIdx =
      this.state.step === 'replay'
        ? Math.min(this.state.replayStepIndex, ds.steps.length - 1)
        : ds.steps.length - 1;
    const step = sim.steps[stepIdx];

    if (hit.kind === 'roof') {
      const site = this.state.sites[hit.roofId];
      const fp = this.geometry.footprints[hit.roofId];
      const snap = step.sites[hit.roofId];
      const storageTxt =
        snap.capacityM3 > 0
          ? ` · ${snap.endStoredM3.toFixed(0)}/${snap.capacityM3} m³ stored`
          : '';
      return {
        canvasSide,
        x,
        y,
        text: `Roof ${hit.roofId} · ${site.areaM2.toLocaleString()} m² (~${fp.schematicHeightM.toFixed(1)} m)${storageTxt}`,
      };
    }
    if (hit.kind === 'outlet') {
      const vol = hit.outletId === 'CB-61879' ? step.southBasinVolumeM3 : step.northOutletVolumeM3;
      const name =
        hit.outletId === 'CB-61879'
          ? 'Mapped Catch Basin CB-61879 (206.3 m)'
          : 'Modeled Block Outlet O-NE (202.1 m)';
      return { canvasSide, x, y, text: `${name} · ${vol.toFixed(1)} m³ reaching drain` };
    }
    if (hit.kind === 'garden') {
      const g = step.garden;
      return {
        canvasSide,
        x,
        y,
        text: g.installed
          ? `Rain Garden G1 · ${g.endStoredM3.toFixed(1)}/${g.capacityM3} m³ stored · ${g.infiltratedNowM3.toFixed(1)} m³ soaked in`
          : 'Rain Garden Candidate Site G1 (180 m² · $32k est.)',
      };
    }
    if (hit.kind === 'paved') {
      return {
        canvasSide,
        x,
        y,
        text: `Paved Lot P1 · 6,400 m² · ${step.pavedGeneratedM3.toFixed(1)} m³ runoff`,
      };
    }
    if (hit.kind === 'route') {
      return {
        canvasSide,
        x,
        y,
        text: `${hit.route.fromLabel} → ${hit.route.toLabel}: ${hit.route.volumeM3.toFixed(1)} m³`,
      };
    }
    return null;
  }

  private getDraggableAssignmentFor(isRightCanvas: boolean): TankAssignment | null {
    if (
      this.state.step === 'build' &&
      this.state.planMode === 'teaching_3tank' &&
      isRightCanvas
    ) {
      return this.reconcileUserAssignment();
    }
    return null;
  }

  private reconcileUserAssignment(): TankAssignment | null {
    const roofs: RoofAssumption[] = ROOF_ORDER.map((id) => ({
      id,
      objectId: this.state.sites[id].objectId,
      areaM2: this.state.sites[id].areaM2,
      connectableShare: this.state.sites[id].connectableShare,
      available: this.state.sites[id].available,
    }));
    const rec = reconcileAssignmentWithAvailability(roofs, this.state.userAssignment);
    if (rec && !isSameLayout(rec, this.state.userAssignment)) {
      this.state.userAssignment = rec;
    }
    return rec;
  }

  private buildDragPreview(role: TankRole, targetRoofId: RoofId): string {
    const roofs: RoofAssumption[] = ROOF_ORDER.map((id) => ({
      id,
      objectId: this.state.sites[id].objectId,
      areaM2: this.state.sites[id].areaM2,
      connectableShare: this.state.sites[id].connectableShare,
      available: this.state.sites[id].available,
    }));
    const preview = previewTankTransfer(
      roofs,
      this.state.userAssignment,
      role,
      targetRoofId,
      10,
      { runoffCoefficient: 0.9, tankCapacityM3: 40 },
    );
    const twoStorm = simulateNetwork(
      this.state.sites,
      tankAssignmentToPlan(preview.nextAssignment),
      RAINFALL_DATASETS.two_storm_teaching,
      false,
    );
    return `Drop → ${preview.nextAssignment.primary}×2 + ${preview.nextAssignment.secondary}×1 · ${twoStorm.totalCapturedOnceM3.toFixed(1)} m³ (2-storm)`;
  }

  private commitUserTankMove(
    role: TankRole,
    targetRoofId: RoofId,
    animateGlide: boolean,
  ): void {
    const prev = this.state.userAssignment;
    const next = transferTankGroup(prev, role, targetRoofId);
    this.state.armedMove = null;
    if (isSameLayout(prev, next)) {
      this.updateUI();
      return;
    }
    this.state.undoStack = [...this.state.undoStack.slice(-19), prev];
    this.state.userAssignment = next;
    if (animateGlide) {
      this.animateTankMove(prev, next);
    } else {
      this.updateUI();
    }
  }

  private animateTankMove(from: TankAssignment, to: TankAssignment): void {
    if (this.moveRafId !== null) cancelAnimationFrame(this.moveRafId);
    this.state.tankMoveTransition = { from, to, progress: 0 };
    this.updateUI();
    const start = performance.now();
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / 450);
      this.state.tankMoveTransition = { from, to, progress: p };
      this.renderMaps();
      if (p < 1) {
        this.moveRafId = requestAnimationFrame(tick);
      } else {
        this.moveRafId = null;
        this.state.tankMoveTransition = null;
        this.updateUI();
      }
    };
    this.moveRafId = requestAnimationFrame(tick);
  }

  private stopReplayTimer(): void {
    if (this.replayTimerId !== null) {
      window.clearTimeout(this.replayTimerId);
      this.replayTimerId = null;
    }
    this.state.isPlayingReplay = false;
  }

  private toggleReplayPlay(): void {
    if (this.state.isPlayingReplay) {
      this.stopReplayTimer();
      this.updateUI();
      return;
    }
    const ds = RAINFALL_DATASETS[this.state.replayDatasetId];
    if (this.state.replayStepIndex >= ds.steps.length - 1) {
      this.state.replayStepIndex = 0;
    }
    this.state.pausedBeforeStorm2 = false;
    this.state.isPlayingReplay = true;
    this.updateUI();
    this.scheduleNextReplayTick();
  }

  private scheduleNextReplayTick(): void {
    if (!this.state.isPlayingReplay) return;
    const ds = RAINFALL_DATASETS[this.state.replayDatasetId];
    this.replayTimerId = window.setTimeout(() => {
      const nextIdx = this.state.replayStepIndex + 1;
      if (nextIdx >= ds.steps.length) {
        this.state.isPlayingReplay = false;
        this.updateUI();
        return;
      }
      this.state.replayStepIndex = nextIdx;
      const step = ds.steps[nextIdx];
      // Pause right after the dry gap (before Storm 2) so free tank space is clearly visible
      if (step.phase === 'dry' && nextIdx + 1 < ds.steps.length && ds.steps[nextIdx + 1].phase === 'storm2') {
        this.state.isPlayingReplay = false;
        this.state.pausedBeforeStorm2 = true;
        this.updateUI();
        return;
      }
      this.updateUI();
      this.scheduleNextReplayTick();
    }, 1150);
  }

  private getCurrentActivePlans(): {
    leftLabel: string;
    rightLabel: string;
    leftPlan: RetrofitPlan;
    rightPlan: RetrofitPlan;
    datasetId: RainfallPeriodId;
  } {
    if (this.state.step === 'trace') {
      return {
        leftLabel: 'Existing Block (No retrofit)',
        rightLabel: 'Existing Block',
        leftPlan: { controls: { A: 'none', B: 'none', C: 'none', D: 'none' }, installRainGarden: false },
        rightPlan: { controls: { A: 'none', B: 'none', C: 'none', D: 'none' }, installRainGarden: false },
        datasetId: 'two_storm_teaching',
      };
    }

    if (this.state.planMode === 'teaching_3tank') {
      const userAssign = this.reconcileUserAssignment() ?? BASELINE_LAYOUT;
      return {
        leftLabel: 'Reference (C×2 + D×1)',
        rightLabel: `Your 3-Tank Plan (${userAssign.primary}×2 + ${userAssign.secondary}×1)`,
        leftPlan: tankAssignmentToPlan({ primary: 'C', secondary: 'D' }),
        rightPlan: tankAssignmentToPlan(userAssign),
        datasetId: this.state.step === 'replay' ? this.state.replayDatasetId : 'two_storm_teaching',
      };
    }

    return {
      leftLabel: 'Baseline (No retrofit)',
      rightLabel: `Your Retrofit (${formatPlanLabel(this.state.mixedPlan)})`,
      leftPlan: { controls: { A: 'none', B: 'none', C: 'none', D: 'none' }, installRainGarden: false },
      rightPlan: this.state.mixedPlan,
      datasetId: this.state.step === 'replay' ? this.state.replayDatasetId : 'planning_oct',
    };
  }

  private updateUI(): void {
    for (const s of ['trace', 'build', 'replay'] as const) {
      this.stepBtns[s].classList.toggle('step-btn--active', this.state.step === s);
      this.stepBtns[s].setAttribute('aria-pressed', String(this.state.step === s));
    }

    const isDual = this.state.step === 'build' || this.state.step === 'replay';
    this.mapsRowEl.classList.toggle('maps-row--dual', isDual);
    this.rightCardEl.hidden = !isDual;

    this.renderToolbar();
    this.renderCardHeaders();
    this.renderInspectorDrawer();
    this.renderBottomStrip();
    this.renderMaps();
  }

  private renderToolbar(): void {
    if (this.state.step === 'trace') {
      const singleStepDataset = {
        ...RAINFALL_DATASETS.two_storm_teaching,
        steps: [
          {
            index: 0,
            label: `Single ${this.state.traceRainfallMm} mm storm`,
            phase: 'storm1' as const,
            rainfallMm: this.state.traceRainfallMm,
            dryDays: 0,
          },
        ],
      };
      const sim = simulateNetwork(
        this.state.sites,
        { controls: { A: 'none', B: 'none', C: 'none', D: 'none' }, installRainGarden: false },
        singleStepDataset,
        false,
      );
      const stepRes = sim.steps[0];
      const isSouth = this.state.selectedOutletId === 'CB-61879';
      const upstreamArea = isSouth ? 47627 : 65764;
      const upstreamDesc = isSouth ? 'Roofs B, C, D + Paved Lot P1' : 'Roofs A, B, C, D + Paved Lot P1';
      const vol = isSouth ? stepRes.southBasinVolumeM3 : stepRes.northOutletVolumeM3;

      this.toolbarEl.innerHTML = `
        <div class="toolbar-group">
          <button type="button" id="tb-cb" class="btn ${isSouth ? 'btn--active' : ''}">CB-61879 (206.3 m)</button>
          <button type="button" id="tb-one" class="btn ${!isSouth ? 'btn--active' : ''}">Outlet O-NE (202.1 m)</button>
          <span class="pill-stat">Upstream: <strong>${upstreamArea.toLocaleString()} m²</strong> (${upstreamDesc})</span>
          <span class="pill-stat">Reaching point: <strong>${vol.toFixed(1)} m³</strong></span>
        </div>
        <div class="toolbar-group">
          <label class="control-inline">Storm
            <input id="tb-trace-rain" type="range" min="0" max="40" step="1" value="${this.state.traceRainfallMm}" />
            <span>${this.state.traceRainfallMm} mm</span>
          </label>
          <button type="button" id="tb-go-build" class="btn btn--primary">Compare retrofit plans →</button>
        </div>
      `;

      this.toolbarEl.querySelector('#tb-cb')?.addEventListener('click', () => {
        this.state.selectedOutletId = 'CB-61879';
        this.state.selection = { kind: 'outlet', outletId: 'CB-61879' };
        this.updateUI();
      });
      this.toolbarEl.querySelector('#tb-one')?.addEventListener('click', () => {
        this.state.selectedOutletId = 'OUTLET-NE';
        this.state.selection = { kind: 'outlet', outletId: 'OUTLET-NE' };
        this.updateUI();
      });
      this.toolbarEl.querySelector('#tb-trace-rain')?.addEventListener('input', (e) => {
        this.state.traceRainfallMm = Number((e.target as HTMLInputElement).value);
        this.updateUI();
      });
      this.toolbarEl.querySelector('#tb-go-build')?.addEventListener('click', () => {
        this.state.step = 'build';
        this.state.selection = null;
        this.updateUI();
      });
      return;
    }

    if (this.state.step === 'build') {
      const isTeach = this.state.planMode === 'teaching_3tank';
      if (isTeach) {
        const thresh = findRoofBReuseThreshold(this.state.sites, RAINFALL_DATASETS.two_storm_teaching);
        this.toolbarEl.innerHTML = `
          <div class="toolbar-group">
            <button type="button" id="pm-teach" class="btn btn--active">3-Tank Two-Storm (124 vs 144 m³)</button>
            <button type="button" id="pm-mixed" class="btn">Mixed Retrofit under Budget</button>
            <span class="pill-stat">Drag tanks on right map · Threshold: Roof B reuse <strong>&gt; ${thresh.dWinMaxDailyM3.toFixed(1)} m³/day</strong></span>
          </div>
          <div class="toolbar-group">
            <label class="control-inline">Roof B reuse
              <input id="tb-b-reuse" type="range" min="0" max="10" step="0.5" value="${this.state.sites.B.dailyReuseM3}" />
              <span>${this.state.sites.B.dailyReuseM3.toFixed(1)} m³/day</span>
            </label>
            <button type="button" id="tb-best-teach" class="btn btn--primary">Pick best (C×2 + B×1)</button>
            <button type="button" id="tb-undo" class="btn" ${this.state.undoStack.length === 0 ? 'disabled' : ''}>Undo</button>
            <button type="button" id="tb-reset" class="btn">Reset</button>
          </div>
        `;

        this.toolbarEl.querySelector('#pm-mixed')?.addEventListener('click', () => {
          this.state.planMode = 'mixed_budget';
          this.state.armedMove = null;
          this.updateUI();
        });
        this.toolbarEl.querySelector('#tb-b-reuse')?.addEventListener('input', (e) => {
          this.state.sites = {
            ...this.state.sites,
            B: { ...this.state.sites.B, dailyReuseM3: Number((e.target as HTMLInputElement).value) },
          };
          this.updateUI();
        });
        this.toolbarEl.querySelector('#tb-best-teach')?.addEventListener('click', () => {
          const prev = this.state.userAssignment;
          const simCD = simulateNetwork(this.state.sites, tankAssignmentToPlan({ primary: 'C', secondary: 'D' }), RAINFALL_DATASETS.two_storm_teaching, false);
          const simCB = simulateNetwork(this.state.sites, tankAssignmentToPlan({ primary: 'C', secondary: 'B' }), RAINFALL_DATASETS.two_storm_teaching, false);
          const best = simCB.totalCapturedOnceM3 > simCD.totalCapturedOnceM3 + 1e-4 ? { primary: 'C' as RoofId, secondary: 'B' as RoofId } : { primary: 'C' as RoofId, secondary: 'D' as RoofId };
          if (!isSameLayout(prev, best)) {
            this.state.undoStack = [...this.state.undoStack, prev];
            this.state.userAssignment = best;
            this.animateTankMove(prev, best);
          }
        });
        this.toolbarEl.querySelector('#tb-undo')?.addEventListener('click', () => {
          if (this.state.undoStack.length === 0) return;
          const prev = this.state.undoStack[this.state.undoStack.length - 1];
          this.state.undoStack = this.state.undoStack.slice(0, -1);
          const cur = this.state.userAssignment;
          this.state.userAssignment = prev;
          this.animateTankMove(cur, prev);
        });
        this.toolbarEl.querySelector('#tb-reset')?.addEventListener('click', () => {
          this.state.sites = createDefaultSiteConfigs();
          this.state.userAssignment = { ...BASELINE_LAYOUT };
          this.state.undoStack = [];
          this.updateUI();
        });
        return;
      }

      // Mixed Retrofit under Budget
      const opt = optimizeMixedRetrofit(
        this.state.sites,
        RAINFALL_DATASETS.planning_oct,
        this.state.budgetUsd,
        this.state.gardenAvailable,
      );
      const curSim = simulateNetwork(this.state.sites, this.state.mixedPlan, RAINFALL_DATASETS.planning_oct, this.state.gardenAvailable);
      const budgetLeft = this.state.budgetUsd - curSim.upfrontEstimateUsd;

      const recControls = opt.sameWinner
        ? `<button type="button" id="tb-apply-outlet" class="btn btn--primary">Apply best (${formatPlanLabel(opt.leastOutlet.plan)} · $${(opt.leastOutlet.upfrontEstimateUsd / 1000).toFixed(0)}k)</button>`
        : `<button type="button" id="tb-apply-outlet" class="btn btn--primary">Least to outlet ($${(opt.leastOutlet.upfrontEstimateUsd / 1000).toFixed(0)}k)</button>
           <button type="button" id="tb-apply-reuse" class="btn">Most reused ($${(opt.mostReused.upfrontEstimateUsd / 1000).toFixed(0)}k)</button>`;

      this.toolbarEl.innerHTML = `
        <div class="toolbar-group">
          <button type="button" id="pm-teach" class="btn">3-Tank Two-Storm</button>
          <button type="button" id="pm-mixed" class="btn btn--active">Mixed Retrofit under Budget</button>
          <label class="control-inline">Budget
            <input id="tb-budget" type="range" min="50000" max="220000" step="10000" value="${this.state.budgetUsd}" />
            <span>$${(this.state.budgetUsd / 1000).toFixed(0)}k</span>
          </label>
          <span class="pill-stat ${budgetLeft < 0 ? 'pill-stat--warn' : ''}">
            Est. upfront: <strong>$${(curSim.upfrontEstimateUsd / 1000).toFixed(0)}k</strong> · Left: <strong>$${(budgetLeft / 1000).toFixed(0)}k</strong> · Upkeep ~$${curSim.annualOmEstimateUsd.toLocaleString()}/yr
          </span>
        </div>
        <div class="toolbar-group">
          <button type="button" id="tb-toggle-garden" class="btn ${this.state.mixedPlan.installRainGarden ? 'btn--garden' : ''}">
            ${this.state.mixedPlan.installRainGarden ? '✓ Rain Garden G1 ($32k)' : '+ Add Rain Garden G1 ($32k)'}
          </button>
          ${recControls}
        </div>
      `;

      this.toolbarEl.querySelector('#pm-teach')?.addEventListener('click', () => {
        this.state.planMode = 'teaching_3tank';
        this.updateUI();
      });
      this.toolbarEl.querySelector('#tb-budget')?.addEventListener('input', (e) => {
        this.state.budgetUsd = Number((e.target as HTMLInputElement).value);
        this.updateUI();
      });
      this.toolbarEl.querySelector('#tb-toggle-garden')?.addEventListener('click', () => {
        this.state.mixedPlan = {
          ...this.state.mixedPlan,
          installRainGarden: !this.state.mixedPlan.installRainGarden,
        };
        this.updateUI();
      });
      this.toolbarEl.querySelector('#tb-apply-outlet')?.addEventListener('click', () => {
        this.state.mixedPlan = opt.leastOutlet.plan;
        this.updateUI();
      });
      this.toolbarEl.querySelector('#tb-apply-reuse')?.addEventListener('click', () => {
        this.state.mixedPlan = opt.mostReused.plan;
        this.updateUI();
      });
      return;
    }

    // Step 3: Replay storms + Blind Storm Challenge
    const ds = RAINFALL_DATASETS[this.state.replayDatasetId];
    const pauseNote = this.state.pausedBeforeStorm2
      ? `<span class="pill-stat pill-stat--warn">Paused before Storm 2 — inspect free tank capacity</span>`
      : '';

    this.toolbarEl.innerHTML = `
      <div class="toolbar-group">
        <label class="control-inline">Rainfall period
          <select id="tb-period">
            <option value="two_storm_teaching" ${this.state.replayDatasetId === 'two_storm_teaching' ? 'selected' : ''}>Two-Storm Teaching (124 vs 144 m³)</option>
            <option value="planning_oct" ${this.state.replayDatasetId === 'planning_oct' ? 'selected' : ''}>Planning Period (Oct 14–18, 2024)</option>
            <option value="blind_nov" ${this.state.replayDatasetId === 'blind_nov' ? 'selected' : ''}>Blind Validation (Nov 2–6, 2024 · unseen)</option>
            <option value="stress_tight_low_reuse" ${this.state.replayDatasetId === 'stress_tight_low_reuse' ? 'selected' : ''}>Stress: Tight Storms (Low Reuse)</option>
            <option value="stress_long_gap_reuse" ${this.state.replayDatasetId === 'stress_long_gap_reuse' ? 'selected' : ''}>Stress: 6-Day Gap (High Reuse)</option>
          </select>
        </label>
        <span class="pill-stat">${ds.dateRange} · ${ds.samplingInterval} · ${ds.missingValues} missing</span>
        ${pauseNote}
      </div>
      <div class="toolbar-group">
        <button type="button" id="tb-play" class="btn btn--primary">${this.state.isPlayingReplay ? 'Pause' : this.state.pausedBeforeStorm2 ? 'Continue Storm 2' : 'Play storms'}</button>
        <button type="button" id="tb-reset-replay" class="btn">Reset timeline</button>
      </div>
    `;

    this.toolbarEl.querySelector('#tb-period')?.addEventListener('change', (e) => {
      this.stopReplayTimer();
      this.state.replayDatasetId = (e.target as HTMLSelectElement).value as RainfallPeriodId;
      this.state.replayStepIndex = 0;
      this.state.pausedBeforeStorm2 = false;
      this.updateUI();
    });
    this.toolbarEl.querySelector('#tb-play')?.addEventListener('click', () => this.toggleReplayPlay());
    this.toolbarEl.querySelector('#tb-reset-replay')?.addEventListener('click', () => {
      this.stopReplayTimer();
      this.state.replayStepIndex = 0;
      this.state.pausedBeforeStorm2 = false;
      this.updateUI();
    });
  }

  private renderCardHeaders(): void {
    const active = this.getCurrentActivePlans();
    const ds =
      this.state.step === 'trace'
        ? {
            ...RAINFALL_DATASETS.two_storm_teaching,
            steps: [
              {
                index: 0,
                label: `${this.state.traceRainfallMm} mm storm`,
                phase: 'storm1' as const,
                rainfallMm: this.state.traceRainfallMm,
                dryDays: 0,
              },
            ],
          }
        : RAINFALL_DATASETS[active.datasetId];

    const stepIdx =
      this.state.step === 'replay'
        ? Math.min(this.state.replayStepIndex, ds.steps.length - 1)
        : ds.steps.length - 1;

    const leftSim = simulateNetwork(this.state.sites, active.leftPlan, ds, this.state.gardenAvailable);
    const leftStep = leftSim.steps[stepIdx];

    if (this.state.step === 'trace') {
      const selOutlet = this.state.selectedOutletId;
      const outletVol =
        selOutlet === 'CB-61879' ? leftStep.southBasinVolumeM3 : leftStep.northOutletVolumeM3;
      this.leftHeadEl.innerHTML = `
        <span class="map-card-title">Brampton Block Drainage Map · ${this.state.traceRainfallMm} mm storm</span>
        <div class="map-card-metrics">
          <span>Selected: <strong>${selOutlet}</strong></span>
          <span class="metric-amber">Volume reaching ${selOutlet}: ${outletVol.toFixed(1)} m³</span>
          <span>Click any drainage point, route, or roof</span>
        </div>
      `;
      return;
    }

    const rightSim = simulateNetwork(this.state.sites, active.rightPlan, ds, this.state.gardenAvailable);
    const rightStep = rightSim.steps[stepIdx];

    if (this.state.planMode === 'teaching_3tank' && this.state.step === 'build') {
      this.leftHeadEl.innerHTML = `
        <span class="map-card-title">${active.leftLabel}</span>
        <div class="map-card-metrics">
          <span>Storm 1: <strong>${leftSim.storm1CaptureM3.toFixed(0)}</strong> → Reused: <strong>${leftSim.dryGapReusedM3.toFixed(0)}</strong> → Storm 2: <strong>${leftSim.storm2CaptureM3.toFixed(0)}</strong></span>
          <span class="metric-blue">Total: ${leftSim.totalCapturedOnceM3.toFixed(1)} m³</span>
        </div>
      `;
      this.rightHeadEl.innerHTML = `
        <span class="map-card-title">${active.rightLabel}</span>
        <div class="map-card-metrics">
          <span>Storm 1: <strong>${rightSim.storm1CaptureM3.toFixed(0)}</strong> → Reused: <strong>${rightSim.dryGapReusedM3.toFixed(0)}</strong> → Storm 2: <strong>${rightSim.storm2CaptureM3.toFixed(0)}</strong></span>
          <span class="metric-blue">Total: ${rightSim.totalCapturedOnceM3.toFixed(1)} m³</span>
        </div>
      `;
      return;
    }

    const baseOut = Math.max(0.01, leftStep.cumulativeOutletM3);
    const rightSavedPct = Math.round(((baseOut - rightStep.cumulativeOutletM3) / baseOut) * 100);
    const pctTag = rightSavedPct > 0 ? ` (−${rightSavedPct}% to drain)` : '';

    this.leftHeadEl.innerHTML = `
      <span class="map-card-title">${active.leftLabel}</span>
      <div class="map-card-metrics">
        <span class="metric-blue">${leftStep.cumulativeCapturedOnceM3.toFixed(1)} m³ kept out</span>
        <span class="metric-amber">${leftStep.cumulativeOutletM3.toFixed(1)} m³ to drain</span>
      </div>
    `;
    this.rightHeadEl.innerHTML = `
      <span class="map-card-title">${active.rightLabel}</span>
      <div class="map-card-metrics">
        <span class="metric-blue">${rightStep.cumulativeCapturedOnceM3.toFixed(1)} m³ kept out${pctTag}</span>
        <span class="metric-amber">${rightStep.cumulativeOutletM3.toFixed(1)} m³ to drain</span>
      </div>
    `;
  }

  private renderInspectorDrawer(): void {
    const sel = this.state.selection;
    if (!sel) {
      this.drawerEl.hidden = true;
      return;
    }

    this.drawerEl.hidden = false;
    const active = this.getCurrentActivePlans();
    const ds =
      this.state.step === 'trace'
        ? {
            ...RAINFALL_DATASETS.two_storm_teaching,
            steps: [
              {
                index: 0,
                label: `${this.state.traceRainfallMm} mm`,
                phase: 'storm1' as const,
                rainfallMm: this.state.traceRainfallMm,
                dryDays: 0,
              },
            ],
          }
        : RAINFALL_DATASETS[active.datasetId];
    const sim = simulateNetwork(this.state.sites, active.rightPlan, ds, this.state.gardenAvailable);
    const stepIdx =
      this.state.step === 'replay'
        ? Math.min(this.state.replayStepIndex, ds.steps.length - 1)
        : ds.steps.length - 1;
    const stepSnap = sim.steps[stepIdx];

    if (sel.kind === 'outlet') {
      const isSouth = sel.outletId === 'CB-61879';
      this.drawerEl.innerHTML = `
        <div class="drawer-head">
          <div>
            <h2 class="drawer-title">${isSouth ? 'Catch Basin CB-61879' : 'Modeled Outlet O-NE'}</h2>
            <div class="drawer-sub">${isSouth ? 'Mapped Brampton asset · Elev. 206.31 m' : 'Modeled block outlet via CB-56838 · Elev. 202.05 m'}</div>
          </div>
          <button type="button" id="dr-close" class="close-btn">×</button>
        </div>
        <div class="drawer-section">
          <div><strong>Upstream contributing area:</strong> ${isSouth ? '47,627 m² (Roofs B, C, D + P1)' : '65,764 m² (Entire block)'}</div>
          <div><strong>Step runoff reaching point:</strong> ${(isSouth ? stepSnap.southBasinVolumeM3 : stepSnap.northOutletVolumeM3).toFixed(2)} m³</div>
          <div><strong>Cumulative over period:</strong> ${(isSouth ? sim.totalSouthBasinM3 : sim.totalOutletM3).toFixed(2)} m³</div>
          <div class="drawer-note">
            <strong>Evidence note:</strong> Surface flow slopes northeast from ~209 m (B/C/D) to 206.3 m (CB-61879) and 202.1 m (CB-56838) based on Brampton 1m contours. Roof-to-pipe connections are assumed.
          </div>
        </div>
      `;
    } else if (sel.kind === 'route') {
      const r = sel.route;
      this.drawerEl.innerHTML = `
        <div class="drawer-head">
          <div>
            <h2 class="drawer-title">${r.fromLabel} → ${r.toLabel}</h2>
            <div class="drawer-sub">${r.kind.replace('_', ' ')} route</div>
          </div>
          <button type="button" id="dr-close" class="close-btn">×</button>
        </div>
        <div class="drawer-section">
          <div><strong>Volume in current step:</strong> ${r.volumeM3.toFixed(2)} m³</div>
          <div><strong>Evidence class:</strong> ${r.evidenceType.replace('_', ' ')}</div>
          <div class="drawer-note">${r.evidenceLabel}</div>
        </div>
      `;
    } else if (sel.kind === 'paved') {
      this.drawerEl.innerHTML = `
        <div class="drawer-head">
          <div>
            <h2 class="drawer-title">Paved Lot P1</h2>
            <div class="drawer-sub">6,400 m² · C = 0.85 · Terrain-inferred flow</div>
          </div>
          <button type="button" id="dr-close" class="close-btn">×</button>
        </div>
        <div class="drawer-section">
          <div><strong>Step runoff:</strong> ${stepSnap.pavedGeneratedM3.toFixed(2)} m³</div>
          <div><strong>Routed to Garden G1:</strong> ${stepSnap.pavedToGardenM3.toFixed(2)} m³</div>
          <div><strong>Bypass to CB-61879:</strong> ${stepSnap.pavedBypassM3.toFixed(2)} m³</div>
        </div>
      `;
    } else if (sel.kind === 'garden') {
      const g = stepSnap.garden;
      this.drawerEl.innerHTML = `
        <div class="drawer-head">
          <div>
            <h2 class="drawer-title">Rain Garden Zone G1</h2>
            <div class="drawer-sub">${RAIN_GARDEN_SPEC.footprintM2} m² · ${RAIN_GARDEN_SPEC.usableStorageM3} m³ storage</div>
          </div>
          <button type="button" id="dr-close" class="close-btn">×</button>
        </div>
        <div class="drawer-section">
          <div><strong>Status:</strong> ${g.installed ? 'Installed' : 'Candidate site (not installed)'}</div>
          <div><strong>Routed inflow (P1 + C/D overflow):</strong> ${g.routedInflowM3.toFixed(2)} m³</div>
          <div><strong>Infiltrated (step):</strong> ${g.infiltratedNowM3.toFixed(2)} m³</div>
          <div><strong>Stored / Overflow:</strong> ${g.endStoredM3.toFixed(2)} / ${g.overflowNowM3.toFixed(2)} m³</div>
          <div class="drawer-note"><strong>Prototype estimate:</strong> $${RAIN_GARDEN_SPEC.upfrontEstimateUsd.toLocaleString()} upfront · $${RAIN_GARDEN_SPEC.annualOmEstimateUsd.toLocaleString()}/yr O&amp;M. ${RAIN_GARDEN_SPEC.costBasis}</div>
          <button type="button" id="dr-toggle-garden" class="btn btn--garden">
            ${this.state.mixedPlan.installRainGarden ? 'Remove Rain Garden G1' : 'Install Rain Garden G1 ($32k)'}
          </button>
        </div>
      `;
      this.drawerEl.querySelector('#dr-toggle-garden')?.addEventListener('click', () => {
        this.state.mixedPlan = {
          ...this.state.mixedPlan,
          installRainGarden: !this.state.mixedPlan.installRainGarden,
        };
        this.updateUI();
      });
    } else {
      // Selected roof
      const roofId = sel.roofId;
      const site = this.state.sites[roofId];
      const fp = this.geometry.footprints[roofId];
      const snap = stepSnap.sites[roofId];
      const gen = Math.max(0.001, snap.generatedM3);
      const capW = (snap.capturedNowM3 / gen) * 100;
      const bypW = (snap.bypassM3 / gen) * 100;
      const ovfW = (snap.overflowNowM3 / gen) * 100;

      const ctrlOptions =
        this.state.step !== 'trace' && this.state.planMode === 'mixed_budget'
          ? `<div class="drawer-row">
              <label for="dr-ctrl">Control</label>
              <select id="dr-ctrl">
                <option value="none" ${this.state.mixedPlan.controls[roofId] === 'none' ? 'selected' : ''}>None ($0)</option>
                <option value="cistern_20" ${this.state.mixedPlan.controls[roofId] === 'cistern_20' ? 'selected' : ''}>20 m³ Cistern (~$28k)</option>
                <option value="cistern_40" ${this.state.mixedPlan.controls[roofId] === 'cistern_40' ? 'selected' : ''}>40 m³ Cistern (~$46k)</option>
                <option value="cistern_80" ${this.state.mixedPlan.controls[roofId] === 'cistern_80' ? 'selected' : ''}>2×40 m³ (~$84k)</option>
              </select>
            </div>`
          : '';

      this.drawerEl.innerHTML = `
        <div class="drawer-head">
          <div>
            <h2 class="drawer-title">Roof ${roofId} · ${CONTROL_CATALOG[active.rightPlan.controls[roofId]].shortLabel}</h2>
            <div class="drawer-sub">OBJECTID ${site.objectId} · ${site.areaM2.toLocaleString()} m² · ~${fp.schematicHeightM.toFixed(1)} m schematic</div>
          </div>
          <button type="button" id="dr-close" class="close-btn">×</button>
        </div>

        <div class="flow-box">
          <div class="drawer-row">
            <strong>Step flow</strong>
            <span>${snap.generatedM3.toFixed(2)} m³ runoff</span>
          </div>
          <div class="flow-bar">
            <div style="width:${capW.toFixed(1)}%;background:var(--blue)"></div>
            <div style="width:${bypW.toFixed(1)}%;background:var(--amber)"></div>
            <div style="width:${ovfW.toFixed(1)}%;background:var(--amber-dark)"></div>
          </div>
          <div class="flow-legend">
            <span>Stored: <strong>${snap.capturedNowM3.toFixed(1)} m³</strong></span>
            <span>Unconnected (Bypass): <strong>${snap.bypassM3.toFixed(1)} m³</strong></span>
            <span>Tank full (Overflow): <strong>${snap.overflowNowM3.toFixed(1)} m³</strong></span>
          </div>
          <div class="flow-legend">
            <span>Stored: <strong>${snap.endStoredM3.toFixed(1)} / ${snap.capacityM3} m³</strong></span>
            <span>Free space: <strong>${snap.freeCapacityM3.toFixed(1)} m³</strong></span>
            <span>Reused: <strong>${snap.reusedNowM3.toFixed(1)} m³</strong></span>
          </div>
        </div>

        <div class="drawer-section">
          ${ctrlOptions}
          <div class="drawer-row">
            <label for="dr-share">Connectable share</label>
            <input id="dr-share" type="range" min="0" max="100" step="1" value="${Math.round(site.connectableShare * 100)}" />
            <span><strong>${Math.round(site.connectableShare * 100)}%</strong></span>
          </div>
          <div class="drawer-row">
            <label for="dr-reuse">Non-potable reuse</label>
            <input id="dr-reuse" type="range" min="0" max="10" step="0.5" value="${site.dailyReuseM3}" />
            <span><strong>${site.dailyReuseM3.toFixed(1)} m³/d</strong></span>
          </div>
          <label class="drawer-row" style="justify-content:flex-start;cursor:pointer;">
            <input id="dr-avail" type="checkbox" ${site.available ? 'checked' : ''} />
            <span>Available for installation</span>
          </label>
          <div class="drawer-note ${!site.available ? 'drawer-note--warn' : ''}">
            <strong>Site unknowns / verification:</strong> ${site.unknownsNote}
          </div>
        </div>
      `;

      this.drawerEl.querySelector('#dr-ctrl')?.addEventListener('change', (e) => {
        const val = (e.target as HTMLSelectElement).value as ControlOptionId;
        this.state.mixedPlan = {
          ...this.state.mixedPlan,
          controls: { ...this.state.mixedPlan.controls, [roofId]: val },
        };
        this.updateUI();
      });
      this.drawerEl.querySelector('#dr-share')?.addEventListener('input', (e) => {
        this.state.sites = {
          ...this.state.sites,
          [roofId]: { ...site, connectableShare: Number((e.target as HTMLInputElement).value) / 100 },
        };
        this.updateUI();
      });
      this.drawerEl.querySelector('#dr-reuse')?.addEventListener('input', (e) => {
        this.state.sites = {
          ...this.state.sites,
          [roofId]: { ...site, dailyReuseM3: Number((e.target as HTMLInputElement).value) },
        };
        this.updateUI();
      });
      this.drawerEl.querySelector('#dr-avail')?.addEventListener('change', (e) => {
        this.state.sites = {
          ...this.state.sites,
          [roofId]: { ...site, available: (e.target as HTMLInputElement).checked },
        };
        this.updateUI();
      });
    }

    this.drawerEl.querySelector('#dr-close')?.addEventListener('click', () => {
      this.state.selection = null;
      this.updateUI();
    });
  }

  private renderBottomStrip(): void {
    if (this.state.step === 'trace') {
      this.bottomStripEl.innerHTML = `
        <span>Click <strong>CB-61879</strong> or <strong>Outlet O-NE</strong> to highlight upstream catchments, or click any route line to inspect its evidence and modeled volume.</span>
        <span>Costs and demands shown in Step 2 are prototype estimates (TRCA/STEP pattern).</span>
      `;
      return;
    }

    if (this.state.step === 'build') {
      if (this.state.planMode === 'teaching_3tank') {
        const simCD = simulateNetwork(this.state.sites, tankAssignmentToPlan({ primary: 'C', secondary: 'D' }), RAINFALL_DATASETS.two_storm_teaching, false);
        const simUser = simulateNetwork(this.state.sites, tankAssignmentToPlan(this.reconcileUserAssignment() ?? BASELINE_LAYOUT), RAINFALL_DATASETS.two_storm_teaching, false);
        const preS2User = simUser.steps[1].sites;
        const freeSummary = ROOF_ORDER.filter((r) => preS2User[r].capacityM3 > 0)
          .map((r) => `${r}: ${preS2User[r].freeCapacityM3.toFixed(1)} m³ free`)
          .join(' · ');

        this.bottomStripEl.innerHTML = `
          <span><strong>Free space before Storm 2 (Your plan):</strong> ${freeSummary}</span>
          <span>C×2 + D×1: <strong>${simCD.totalCapturedOnceM3.toFixed(1)} m³</strong> vs Your plan: <strong>${simUser.totalCapturedOnceM3.toFixed(1)} m³</strong></span>
        `;
      } else {
        const opt = optimizeMixedRetrofit(this.state.sites, RAINFALL_DATASETS.planning_oct, this.state.budgetUsd, this.state.gardenAvailable);
        const tradeText = opt.sameWinner
          ? `Same plan (${formatPlanLabel(opt.leastOutlet.plan)}) wins both least runoff to outlet and most water reused.`
          : `Trade-off: Most reused (${formatPlanLabel(opt.mostReused.plan)}) reuses +${opt.reuseTradeoffM3.toFixed(1)} m³, sends +${opt.outletTradeoffM3.toFixed(1)} m³ more to outlet, and differs by $${Math.abs(opt.costDifferenceUsd).toLocaleString()}.`;
        this.bottomStripEl.innerHTML = `
          <span><strong>Budget optimizer (${opt.feasibleCount} feasible plans):</strong> ${tradeText}</span>
          <span>Prototype cost estimates only (capital &amp; O&amp;M kept separate).</span>
        `;
      }
      return;
    }

    // Step 3: Shared Timeline + Blind Storm Challenge Leaderboard
    const ds = RAINFALL_DATASETS[this.state.replayDatasetId];
    const stepChips = ds.steps
      .map(
        (s, idx) =>
          `<button type="button" class="step-chip ${idx === this.state.replayStepIndex ? 'step-chip--active' : ''}" data-step-idx="${idx}">${s.label}</button>`,
      )
      .join('');

    // Lock plans evaluated on Planning Period (Oct 14–18), then evaluate ALL on active `ds`!
    const planningDs = RAINFALL_DATASETS.planning_oct;
    const singleStormDs = { ...planningDs, steps: [planningDs.steps[0]] };

    const noRetrofitPlan: RetrofitPlan = { controls: { A: 'none', B: 'none', C: 'none', D: 'none' }, installRainGarden: false };
    const biggestFirstPlan = tankAssignmentToPlan(selectBiggestRoofsBaseline(
      ROOF_ORDER.map((id) => ({
        id,
        objectId: this.state.sites[id].objectId,
        areaM2: this.state.sites[id].areaM2,
        connectableShare: this.state.sites[id].connectableShare,
        available: this.state.sites[id].available,
      })),
    ) ?? BASELINE_LAYOUT);
    const best1StormPlan = optimizeMixedRetrofit(this.state.sites, singleStormDs, this.state.budgetUsd, this.state.gardenAvailable).leastOutlet.plan;
    const bestPlanningPlan = optimizeMixedRetrofit(this.state.sites, planningDs, this.state.budgetUsd, this.state.gardenAvailable).leastOutlet.plan;
    const activePlans = this.getCurrentActivePlans();

    const entries: Array<{ label: string; sim: SimulationSummary }> = [
      { label: 'No retrofit', sim: simulateNetwork(this.state.sites, noRetrofitPlan, ds, this.state.gardenAvailable) },
      { label: 'Biggest roofs', sim: simulateNetwork(this.state.sites, biggestFirstPlan, ds, this.state.gardenAvailable) },
      { label: 'Best 1-storm', sim: simulateNetwork(this.state.sites, best1StormPlan, ds, this.state.gardenAvailable) },
      { label: 'Best planning', sim: simulateNetwork(this.state.sites, bestPlanningPlan, ds, this.state.gardenAvailable) },
      { label: 'Your plan', sim: simulateNetwork(this.state.sites, activePlans.rightPlan, ds, this.state.gardenAvailable) },
    ];

    const noRetrofitSim = entries[0].sim;
    const baseTotalOut = Math.max(0.01, noRetrofitSim.totalOutletM3);
    const minOutlet = Math.min(...entries.map((e) => e.sim.totalOutletM3));
    const chipsHtml = entries
      .map((e) => {
        const isBest = Math.abs(e.sim.totalOutletM3 - minOutlet) < 0.05;
        const keptOut = Math.max(0, noRetrofitSim.totalOutletM3 - e.sim.totalOutletM3);
        const pct = Math.round((keptOut / baseTotalOut) * 100);
        const statText =
          e.label === 'No retrofit'
            ? `${e.sim.totalOutletM3.toFixed(0)} m³ to drain`
            : `${keptOut.toFixed(0)} m³ kept out (−${pct}%)`;
        return `<span class="lb-item ${isBest ? 'lb-item--best' : ''}">${e.label}: <strong>${statText}</strong></span>`;
      })
      .join('');

    this.bottomStripEl.innerHTML = `
      <div class="timeline-steps">${stepChips}</div>
      <div class="leaderboard-row">${chipsHtml}</div>
    `;

    this.bottomStripEl.querySelectorAll<HTMLButtonElement>('.step-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.stopReplayTimer();
        this.state.replayStepIndex = Number(btn.dataset.stepIdx);
        this.state.pausedBeforeStorm2 = false;
        this.updateUI();
      });
    });
  }

  private renderMaps(): void {
    const active = this.getCurrentActivePlans();
    const ds =
      this.state.step === 'trace'
        ? {
            ...RAINFALL_DATASETS.two_storm_teaching,
            steps: [
              {
                index: 0,
                label: `${this.state.traceRainfallMm} mm`,
                phase: 'storm1' as const,
                rainfallMm: this.state.traceRainfallMm,
                dryDays: 0,
              },
            ],
          }
        : RAINFALL_DATASETS[active.datasetId];

    const stepIdx =
      this.state.step === 'replay'
        ? Math.min(this.state.replayStepIndex, ds.steps.length - 1)
        : ds.steps.length - 1;

    const leftSim = simulateNetwork(this.state.sites, active.leftPlan, ds, this.state.gardenAvailable);
    const rightSim = simulateNetwork(this.state.sites, active.rightPlan, ds, this.state.gardenAvailable);

    const availableByRoof: Record<RoofId, boolean> = {
      A: this.state.sites.A.available,
      B: this.state.sites.B.available,
      C: this.state.sites.C.available,
      D: this.state.sites.D.available,
    };

    const now = performance.now();
    const selectedRoofId = this.state.selection?.kind === 'roof' ? this.state.selection.roofId : null;
    const selectedRouteId = this.state.selection?.kind === 'route' ? this.state.selection.route.id : null;

    this.leftCanvas.render({
      stepResult: leftSim.steps[stepIdx],
      plan: active.leftPlan,
      availableByRoof,
      selectedOutletId: this.state.selectedOutletId,
      selectedRoofId,
      selectedRouteId,
      selectedPaved: this.state.selection?.kind === 'paved',
      selectedGarden: this.state.selection?.kind === 'garden',
      hoveredRoofId: this.state.hoveredRoofId,
      hoverTooltip: this.state.hoverTooltip?.canvasSide === 'left' ? this.state.hoverTooltip : null,
      dimNonContributing: this.state.step === 'trace',
      showFillBars: this.state.step !== 'trace',
      showRoutes: this.state.step === 'trace' || this.state.step === 'replay',
      draggableTanksAssignment: null,
      dragState: null,
      armedMove: null,
      tankMoveTransition: null,
      animClockMs: now,
      maxRouteVolumeM3: 150,
    });

    if (!this.rightCardEl.hidden) {
      const draggable = this.getDraggableAssignmentFor(true);
      this.rightCanvas.render({
        stepResult: rightSim.steps[stepIdx],
        plan: active.rightPlan,
        availableByRoof,
        selectedOutletId: this.state.selectedOutletId,
        selectedRoofId,
        selectedRouteId,
        selectedPaved: this.state.selection?.kind === 'paved',
        selectedGarden: this.state.selection?.kind === 'garden',
        hoveredRoofId: this.state.hoveredRoofId,
        hoverTooltip: this.state.hoverTooltip?.canvasSide === 'right' ? this.state.hoverTooltip : null,
        dimNonContributing: false,
        showFillBars: true,
        showRoutes: this.state.step === 'replay',
        draggableTanksAssignment: draggable,
        dragState: this.state.dragState,
        armedMove: this.state.armedMove,
        tankMoveTransition: this.state.tankMoveTransition,
        animClockMs: now,
        maxRouteVolumeM3: 150,
      });
    }
  }
}
