import { loadCityGeometry, type FootprintGeometryDataset } from '../data/geometryLoader';
import { RAINFALL_DATASETS, type RainfallPeriodId } from '../data/rainfall';
import { CITIES, type CityId, type RoofId } from '../data/scenario';
import { cubicMetresToLitres, formatLitreCountRounded, formatLitres, formatLitresRounded, litresToCubicMetres } from '../data/volume';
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
  optimizeMixedRetrofit,
  simulateNetwork,
  tankAssignmentToPlan,
  type ControlOptionId,
  type DrainagePointId,
  type RetrofitPlan,
  type RouteFlowRecord,
  type PlanSearchGoal,
  type PlanSearchResult,
  type SimulationStepResult,
  type SimulationSummary,
  type SiteConfig,
} from '../model/network';
import {
  DrainageNeighborhoodCanvas,
  type ArmedMoveState,
  type CameraState,
  type DragState,
  type MapClickHit,
  type TankMoveTransition,
} from './mapRenderer';
import { IntroStage } from './introStage';
import { parseEntryRoute } from './introUrl';

type TopMode = 'compare' | 'trace';
type PlanMode = 'teaching_3tank' | 'mixed_budget';
type MobileActiveSide = 'left' | 'right';
type UtilityPanel = 'key' | 'advanced' | 'leaderboard' | 'optimizer' | null;

type InspectorSelection =
  | { readonly kind: 'roof'; readonly roofId: RoofId }
  | { readonly kind: 'outlet'; readonly outletId: DrainagePointId }
  | { readonly kind: 'route'; readonly route: RouteFlowRecord }
  | { readonly kind: 'paved' }
  | { readonly kind: 'garden' }
  | null;

interface AppState {
  cityId: CityId;
  mode: TopMode;
  planMode: PlanMode;
  sites: Record<RoofId, SiteConfig>;
  gardenAvailable: boolean;
  budgetUsd: number;

  // Two preloaded layouts on Compare open: Reference (C×2+D×1) vs Your plan (starts C×2+B×1 or toggleable)
  userAssignment: TankAssignment;
  undoStack: TankAssignment[];
  mixedPlan: RetrofitPlan;

  // Timeline & Rainfall
  rainfallDatasetId: RainfallPeriodId;
  stepIndex: number;
  stepProgress: number;
  isPlaying: boolean;
  pausedBeforeStorm2: boolean;
  traceRainfallMm: number;

  // Shared synced zoom & pan camera
  camera: CameraState;
  mobileSide: MobileActiveSide;
  utilityPanel: UtilityPanel;
  showTerrain: boolean;

  // Selection & Interactions
  selectedOutletId: DrainagePointId;
  selection: InspectorSelection;
  hoveredRoofId: RoofId | null;
  hoverTooltip: {
    readonly canvasSide: 'left' | 'right';
    readonly x: number;
    readonly y: number;
    readonly text: string;
  } | null;
  dragState: DragState | null;
  armedMove: ArmedMoveState | null;
  tankMoveTransition: TankMoveTransition | null;
}

const ROOF_ORDER: readonly RoofId[] = ['A', 'B', 'C', 'D'];
const DEFAULT_CAMERA: CameraState = { zoom: 1, panX: 0, panY: 0 };

function renderLayoutBlocks(assignment: TankAssignment): string {
  return `<span class="tank-blocks"><span class="tank-block">${assignment.primary}×2</span><span class="tank-block">${assignment.secondary}×1</span></span>`;
}

function quickPhaseFade(progress: number): number {
  const ramp = Math.max(0, Math.min(1, progress * 4));
  return 1 - Math.pow(1 - ramp, 3);
}

function tankRoomM3(step: SimulationStepResult): number {
  return Object.values(step.sites).reduce((sum, site) => sum + site.freeCapacityM3, 0);
}

export class CatchmentShiftApp {
  private readonly root: HTMLElement;
  private geometry: FootprintGeometryDataset;
  private state: AppState;

  private leftCanvas!: DrainageNeighborhoodCanvas;
  private rightCanvas!: DrainageNeighborhoodCanvas;
  private leftCanvasEl!: HTMLCanvasElement;
  private rightCanvasEl!: HTMLCanvasElement;

  private replayRafId: number | null = null;
  private replayStartedAt = 0;
  private replayStartProgress = 0;
  private moveRafId: number | null = null;
  private pointerDownPos: { x: number; y: number } | null = null;
  private panOrigin: { startX: number; startY: number; panX: number; panY: number } | null = null;
  private activePointers = new Map<number, { x: number; y: number }>();
  private lastPinchDist: number | null = null;
  private optimizerWorker: Worker | null = null;
  private optimizerRequestId = 0;
  private optimizerLoading = false;
  private optimizerShowSkeleton = false;
  private optimizerTestedCount = 0;
  private optimizerResult: PlanSearchResult | null = null;
  private optimizerPreview: SimulationSummary | null = null;
  private optimizerGoal: PlanSearchGoal = 'least_runoff';
  private optimizerTargetM3 = 25;
  private optimizerSkeletonTimer: number | null = null;
  private optimizerError: string | null = null;

  private modeCompareBtn!: HTMLButtonElement;
  private modeTraceBtn!: HTMLButtonElement;
  private citySelect!: HTMLSelectElement;
  private rainSelect!: HTMLSelectElement;
  private keyBtn!: HTMLButtonElement;
  private advBtn!: HTMLButtonElement;
  private compareOtherBtn!: HTMLButtonElement;

  private heroBarEl!: HTMLElement;
  private timelineBarEl!: HTMLElement;
  private mapsRowEl!: HTMLElement;
  private leftCardEl!: HTMLElement;
  private rightCardEl!: HTMLElement;
  private leftHeadEl!: HTMLElement;
  private rightHeadEl!: HTMLElement;
  private inspectorDrawerEl!: HTMLElement;
  private utilityDrawerEl!: HTMLElement;
  private appShellEl!: HTMLElement;

  constructor(root: HTMLElement) {
    this.root = root;
    const entry = parseEntryRoute(window.location);
    this.geometry = loadCityGeometry(entry.cityId);

    this.state = {
      cityId: entry.cityId,
      mode: entry.initialMode,
      planMode: 'teaching_3tank',
      sites: createDefaultSiteConfigs(entry.cityId),
      gardenAvailable: true,
      budgetUsd: 130000,
      // Open directly on the two competing layouts so the story is immediate
      userAssignment: { primary: 'C', secondary: 'B' },
      undoStack: [],
      mixedPlan: {
        controls: { A: 'none', B: 'cistern_40', C: 'cistern_40', D: 'none' },
        installRainGarden: true,
      },
      rainfallDatasetId: 'two_storm_teaching',
      stepIndex: 0,
      stepProgress: 1,
      isPlaying: false,
      pausedBeforeStorm2: false,
      traceRainfallMm: 10,
      camera: { ...DEFAULT_CAMERA },
      mobileSide: 'right',
      utilityPanel: null,
      showTerrain: false,
      selectedOutletId: 'CB-61879',
      selection: null,
      hoveredRoofId: null,
      hoverTooltip: null,
      dragState: null,
      armedMove: null,
      tankMoveTransition: null,
    };

    document.title = `Catchment Shift — ${CITIES[entry.cityId].name} Stormwater Planner`;
    this.renderShell();
    this.setupCanvases();
    this.bindEvents();
    this.startRoutePulse();
    this.updateUI();

    if (!entry.skipIntro) {
      this.mountIntroStage();
    }
  }

  private renderShell(): void {
    this.root.innerHTML = `
      <div class="app-shell">
        <header class="top-header">
          <div class="brand-group">
            <div class="brand-mark">
              <span class="brand-dot" aria-hidden="true"></span>
              <h1>Catchment Shift</h1>
            </div>
            <div class="mode-switch" role="tablist" aria-label="Map mode">
              <button type="button" id="btn-mode-compare" class="mode-btn mode-btn--active">Compare plans</button>
              <button type="button" id="btn-mode-trace" class="mode-btn">Trace runoff</button>
            </div>
          </div>

          <div class="header-controls">
            <label class="select-inline">Location
              <select id="sel-city">
                <option value="brampton">Brampton</option>
                <option value="oakville">Oakville</option>
              </select>
            </label>

            <label class="select-inline">Rainfall
              <select id="sel-rainfall">
                <option value="two_storm_teaching">Two storms (10 + 10 mm)</option>
                <option value="planning_oct">Planning (Oct 14–18)</option>
                <option value="blind_nov">Blind test (Nov 2–6)</option>
                <option value="stress_tight_low_reuse">Stress: Tight storms</option>
                <option value="stress_long_gap_reuse">Stress: 6-day gap</option>
              </select>
            </label>

            <label class="terrain-toggle"><input id="terrain-toggle" type="checkbox" /> Terrain</label>

            <button type="button" id="btn-compare-other" class="btn btn--ghost">Compare other plans</button>
            <button type="button" id="btn-find-best-plan" class="btn btn--primary">Find best plan</button>
            <button type="button" id="btn-key" class="btn btn--ghost">Map key &amp; data</button>
            <button type="button" id="btn-advanced" class="btn">Edit assumptions</button>
          </div>
        </header>

        <section class="command-strip" aria-live="polite">
          <div id="hero-bar" class="hero-block"></div>
          <div id="timeline-bar" class="timeline-cluster"></div>
        </section>

        <main class="workspace">
          <div class="phase-ruler" aria-label="Storm sequence">
            <span>Storm 1</span><i></i><span>Dry gap</span><i></i><span>Storm 2</span>
          </div>
          <div id="maps-row" class="maps-row maps-row--dual">
            <article id="left-card" class="map-card">
              <div class="canvas-wrap">
                <canvas id="canvas-left" class="map-canvas" tabindex="0" aria-label="Reference stormwater map"></canvas>
                <div id="left-head" class="map-corner-overlay"></div>
                <div class="zoom-controls" aria-label="Map zoom controls">
                  <button type="button" class="zoom-btn" data-zoom="in" aria-label="Zoom in">+</button>
                  <button type="button" class="zoom-btn" data-zoom="out" aria-label="Zoom out">−</button>
                  <button type="button" class="zoom-btn" data-zoom="fit">Fit to site</button>
                </div>
              </div>
            </article>

            <article id="right-card" class="map-card">
              <div class="canvas-wrap">
                <canvas id="canvas-right" class="map-canvas" tabindex="0" aria-label="Your plan stormwater map"></canvas>
                <div id="right-head" class="map-corner-overlay"></div>
                <div class="zoom-controls" aria-label="Map zoom controls">
                  <button type="button" class="zoom-btn" data-zoom="in" aria-label="Zoom in">+</button>
                  <button type="button" class="zoom-btn" data-zoom="out" aria-label="Zoom out">−</button>
                  <button type="button" class="zoom-btn" data-zoom="fit">Fit to site</button>
                </div>
              </div>
            </article>
          </div>

          <aside id="inspector-drawer" class="floating-panel" aria-label="Selected site inspector" hidden></aside>
          <aside id="utility-drawer" class="floating-panel floating-panel--left" aria-label="Settings and key" hidden></aside>
        </main>
      </div>
    `;

    this.modeCompareBtn = this.root.querySelector('#btn-mode-compare')!;
    this.modeTraceBtn = this.root.querySelector('#btn-mode-trace')!;
    this.citySelect = this.root.querySelector('#sel-city')!;
    this.rainSelect = this.root.querySelector('#sel-rainfall')!;
    this.compareOtherBtn = this.root.querySelector('#btn-compare-other')!;
    this.keyBtn = this.root.querySelector('#btn-key')!;
    this.advBtn = this.root.querySelector('#btn-advanced')!;
    this.root.querySelector<HTMLInputElement>('#terrain-toggle')!.addEventListener('change', (event) => {
      this.state.showTerrain = (event.target as HTMLInputElement).checked;
      this.renderMaps();
    });

    this.heroBarEl = this.root.querySelector('#hero-bar')!;
    this.timelineBarEl = this.root.querySelector('#timeline-bar')!;
    this.mapsRowEl = this.root.querySelector('#maps-row')!;
    this.leftCardEl = this.root.querySelector('#left-card')!;
    this.rightCardEl = this.root.querySelector('#right-card')!;
    this.leftHeadEl = this.root.querySelector('#left-head')!;
    this.rightHeadEl = this.root.querySelector('#right-head')!;
    this.inspectorDrawerEl = this.root.querySelector('#inspector-drawer')!;
    this.utilityDrawerEl = this.root.querySelector('#utility-drawer')!;
    this.appShellEl = this.root.querySelector('.app-shell')!;
  }

  private mountIntroStage(): void {
    this.appShellEl.classList.add('app-shell--under-intro');
    this.appShellEl.setAttribute('aria-hidden', 'true');

    new IntroStage(this.root, {
      getSimulatorMapRect: () => {
        const useRight =
          this.leftCardEl.classList.contains('map-card--mobile-hidden') &&
          !this.rightCardEl.hidden;
        const wrap = useRight
          ? this.rightCanvasEl.parentElement
          : this.leftCanvasEl.parentElement;
        return wrap?.getBoundingClientRect() ?? null;
      },
      onPrepareSimulator: () => {
        if (this.state.cityId !== 'oakville') {
          this.switchCity('oakville');
        }
        this.state.mode = 'compare';
        this.state.planMode = 'teaching_3tank';
        this.state.rainfallDatasetId = 'two_storm_teaching';
        this.appShellEl.classList.remove('app-shell--under-intro');
        this.appShellEl.removeAttribute('aria-hidden');
        this.updateUI();
        this.triggerResize();
      },
      onEnterSimulator: () => {
        this.appShellEl.classList.remove('app-shell--under-intro');
        this.appShellEl.removeAttribute('aria-hidden');
        this.updateUI();
        this.triggerResize();
        this.leftCanvasEl.focus({ preventScroll: true });
      },
    });
  }

  private switchCity(cityId: CityId): void {
    this.stopReplayTimer();
    this.invalidateOptimizerSearch();
    this.state.cityId = cityId;
    this.geometry = loadCityGeometry(cityId);
    this.leftCanvas.setDataset(this.geometry);
    this.rightCanvas.setDataset(this.geometry);
    this.state.sites = createDefaultSiteConfigs(cityId);
    this.state.userAssignment = { primary: 'C', secondary: 'B' };
    this.state.undoStack = [];
    this.state.stepIndex = 0;
    this.state.stepProgress = 1;
    this.state.pausedBeforeStorm2 = false;
    this.state.camera = { ...DEFAULT_CAMERA };
    this.state.selection = null;
    document.title = `Catchment Shift — ${CITIES[cityId].name} Stormwater Planner`;
  }

  private setupCanvases(): void {
    this.leftCanvasEl = this.root.querySelector('#canvas-left')!;
    this.rightCanvasEl = this.root.querySelector('#canvas-right')!;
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

    const ro = new ResizeObserver(resizeAll);
    ro.observe(this.leftCanvasEl.parentElement!);
    ro.observe(this.rightCanvasEl.parentElement!);

    this.attachCanvasInteractions(this.leftCanvasEl, this.leftCanvas, false);
    this.attachCanvasInteractions(this.rightCanvasEl, this.rightCanvas, true);
  }

  private zoomAroundPoint(canvasEl: HTMLCanvasElement, factor: number, clientX?: number, clientY?: number): void {
    const rect = canvasEl.getBoundingClientRect();
    const cx = clientX !== undefined ? clientX - rect.left : rect.width / 2;
    const cy = clientY !== undefined ? clientY - rect.top : rect.height / 2;
    const oldZoom = this.state.camera.zoom;
    const newZoom = Math.max(0.6, Math.min(5.0, oldZoom * factor));
    if (Math.abs(newZoom - oldZoom) < 1e-4) return;

    const ratio = newZoom / oldZoom;
    const centerX = rect.width / 2;
    const centerY = rect.height / 2;

    this.state.camera = {
      zoom: newZoom,
      panX: cx - centerX - (cx - centerX - this.state.camera.panX) * ratio,
      panY: cy - centerY - (cy - centerY - this.state.camera.panY) * ratio,
    };
    this.renderMaps();
  }

  private attachCanvasInteractions(
    canvasEl: HTMLCanvasElement,
    renderer: DrainageNeighborhoodCanvas,
    isRightCanvas: boolean,
  ): void {
    // Wheel zoom toward cursor
    canvasEl.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.14 : 1 / 1.14;
        this.zoomAroundPoint(canvasEl, factor, e.clientX, e.clientY);
      },
      { passive: false },
    );

    canvasEl.addEventListener('pointerdown', (e) => {
      const rect = canvasEl.getBoundingClientRect();
      const coords = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      this.activePointers.set(e.pointerId, coords);

      // Pinch-to-zoom initialization
      if (this.activePointers.size === 2) {
        const pts = [...this.activePointers.values()];
        this.lastPinchDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        this.panOrigin = null;
        this.state.dragState = null;
        return;
      }

      const draggable = this.getDraggableAssignmentFor(isRightCanvas);
      const hit = renderer.hitTest(e.clientX, e.clientY, this.state.camera, draggable);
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
        return;
      }

      // Otherwise prepare background drag-to-pan
      this.panOrigin = {
        startX: coords.x,
        startY: coords.y,
        panX: this.state.camera.panX,
        panY: this.state.camera.panY,
      };
    });

    canvasEl.addEventListener('pointermove', (e) => {
      const rect = canvasEl.getBoundingClientRect();
      const coords = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      if (this.activePointers.has(e.pointerId)) {
        this.activePointers.set(e.pointerId, coords);
      }

      // Pinch-to-zoom on touchscreens
      if (this.activePointers.size === 2 && this.lastPinchDist) {
        const pts = [...this.activePointers.values()];
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        const midX = (pts[0].x + pts[1].x) / 2 + rect.left;
        const midY = (pts[0].y + pts[1].y) / 2 + rect.top;
        if (dist > 10 && this.lastPinchDist > 10) {
          this.zoomAroundPoint(canvasEl, dist / this.lastPinchDist, midX, midY);
        }
        this.lastPinchDist = dist;
        return;
      }

      const draggable = this.getDraggableAssignmentFor(isRightCanvas);

      // Tank tray drag
      if (this.state.dragState && this.pointerDownPos && isRightCanvas) {
        const dist = Math.hypot(coords.x - this.pointerDownPos.x, coords.y - this.pointerDownPos.y);
        const isDragging = this.state.dragState.isDragging || dist > 5;
        let hoverTarget: RoofId | null = null;
        let previewText: string | null = null;

        if (isDragging) {
          const hit = renderer.hitTest(e.clientX, e.clientY, this.state.camera, null);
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

      // Background drag-to-pan
      if (this.panOrigin && this.pointerDownPos) {
        const dist = Math.hypot(coords.x - this.panOrigin.startX, coords.y - this.panOrigin.startY);
        if (dist > 4) {
          this.state.camera = {
            ...this.state.camera,
            panX: this.panOrigin.panX + (coords.x - this.panOrigin.startX),
            panY: this.panOrigin.panY + (coords.y - this.panOrigin.startY),
          };
          canvasEl.style.cursor = 'grabbing';
          this.renderMaps();
          return;
        }
      }

      // Hover tooltip & armed target preview
      const hit = renderer.hitTest(e.clientX, e.clientY, this.state.camera, draggable);
      if (this.state.armedMove && isRightCanvas) {
        const target =
          hit?.kind === 'roof' &&
          this.state.sites[hit.roofId].available &&
          hit.roofId !== this.state.armedMove.sourceRoofId
            ? hit.roofId
            : null;
        const previewText = target ? this.buildDragPreview(this.state.armedMove.role, target) : null;
        if (target !== this.state.armedMove.hoverTargetRoofId) {
          this.state.armedMove = { ...this.state.armedMove, hoverTargetRoofId: target, previewText };
          canvasEl.style.cursor = target ? 'pointer' : 'default';
          this.renderMaps();
        }
        return;
      }

      const hoverRoof = hit?.kind === 'roof' ? hit.roofId : null;
      const tip = this.buildHoverTooltip(isRightCanvas ? 'right' : 'left', coords.x, coords.y, hit);
      if (hoverRoof !== this.state.hoveredRoofId || tip?.text !== this.state.hoverTooltip?.text || tip) {
        this.state.hoveredRoofId = hoverRoof;
        this.state.hoverTooltip = tip;
        this.renderMaps();
      }
      canvasEl.style.cursor = hit?.kind === 'tank' ? 'grab' : hit ? 'pointer' : 'default';
    });

    const endPointer = (e: PointerEvent) => {
      this.activePointers.delete(e.pointerId);
      if (this.activePointers.size < 2) this.lastPinchDist = null;

      if (this.state.dragState) {
        const drag = this.state.dragState;
        this.state.dragState = null;
        this.pointerDownPos = null;
        this.panOrigin = null;
        canvasEl.style.cursor = 'default';

        if (drag.isDragging) {
          if (drag.hoverTargetRoofId) {
            this.commitUserTankMove(drag.role, drag.hoverTargetRoofId, false);
          } else {
            this.renderMaps();
          }
          return;
        }

        this.state.armedMove =
          this.state.armedMove?.role === drag.role
            ? null
            : { role: drag.role, sourceRoofId: drag.sourceRoofId, hoverTargetRoofId: null, previewText: null };
        this.updateUI();
        return;
      }

      const hadPan =
        this.panOrigin &&
        this.pointerDownPos &&
        Math.hypot(
          e.clientX - canvasEl.getBoundingClientRect().left - this.panOrigin.startX,
          e.clientY - canvasEl.getBoundingClientRect().top - this.panOrigin.startY,
        ) > 5;

      this.panOrigin = null;
      this.pointerDownPos = null;
      canvasEl.style.cursor = 'default';
      if (hadPan) return; // Dragging background pans without opening inspector

      const hit = renderer.hitTest(e.clientX, e.clientY, this.state.camera, null);
      if (this.state.armedMove && isRightCanvas) {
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
    };

    canvasEl.addEventListener('pointerup', endPointer);
    canvasEl.addEventListener('pointercancel', endPointer);
    canvasEl.addEventListener('mouseleave', () => {
      this.activePointers.clear();
      this.lastPinchDist = null;
      if (this.panOrigin && !this.state.dragState) {
        this.panOrigin = null;
        this.pointerDownPos = null;
        canvasEl.style.cursor = 'default';
      }
      if (this.state.hoverTooltip || this.state.hoveredRoofId) {
        this.state.hoverTooltip = null;
        this.state.hoveredRoofId = null;
        this.renderMaps();
      }
    });

    canvasEl.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (this.state.armedMove) {
          this.state.armedMove = null;
          this.updateUI();
        } else if (this.state.selection || this.state.utilityPanel) {
          this.state.selection = null;
          this.state.utilityPanel = null;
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

  private bindEvents(): void {
    this.modeCompareBtn.addEventListener('click', () => {
      this.state.mode = 'compare';
      this.state.selection = null;
      this.updateUI();
      this.triggerResize();
    });

    this.modeTraceBtn.addEventListener('click', () => {
      this.stopReplayTimer();
      this.invalidateOptimizerSearch();
      this.state.mode = 'trace';
      this.state.armedMove = null;
      this.updateUI();
      this.triggerResize();
    });

    this.citySelect.addEventListener('change', () => {
      this.switchCity(this.citySelect.value as CityId);
      this.updateUI();
    });

    this.rainSelect.addEventListener('change', () => {
      this.stopReplayTimer();
      this.invalidateOptimizerSearch();
      this.state.rainfallDatasetId = this.rainSelect.value as RainfallPeriodId;
      this.state.stepIndex = 0;
      this.state.stepProgress = 1;
      this.state.pausedBeforeStorm2 = false;
      this.updateUI();
    });

    this.keyBtn.addEventListener('click', () => {
      this.state.utilityPanel = this.state.utilityPanel === 'key' ? null : 'key';
      this.updateUI();
    });

    this.advBtn.addEventListener('click', () => {
      this.state.utilityPanel = this.state.utilityPanel === 'advanced' ? null : 'advanced';
      this.updateUI();
    });

    this.compareOtherBtn.addEventListener('click', () => {
      this.state.utilityPanel = this.state.utilityPanel === 'leaderboard' ? null : 'leaderboard';
      this.updateUI();
    });

    this.root.querySelector('#btn-find-best-plan')?.addEventListener('click', () => {
      this.state.mode = 'compare';
      this.state.planMode = 'mixed_budget';
      this.state.utilityPanel = this.state.utilityPanel === 'optimizer' ? null : 'optimizer';
      this.updateUI();
      this.triggerResize();
    });

    this.root.querySelectorAll<HTMLButtonElement>('.zoom-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const action = btn.dataset.zoom;
        const targetCanvas =
          btn.closest('.canvas-wrap')?.querySelector<HTMLCanvasElement>('.map-canvas') ??
          this.leftCanvasEl;
        if (action === 'in') this.zoomAroundPoint(targetCanvas, 1.25);
        else if (action === 'out') this.zoomAroundPoint(targetCanvas, 1 / 1.25);
        else {
          this.state.camera = { ...DEFAULT_CAMERA };
          this.renderMaps();
        }
      });
    });
  }

  private triggerResize(): void {
    requestAnimationFrame(() => {
      const lr = this.leftCanvasEl.parentElement!.getBoundingClientRect();
      this.leftCanvas.resize(lr.width, lr.height);
      if (!this.rightCardEl.hidden) {
        const rr = this.rightCanvasEl.parentElement!.getBoundingClientRect();
        this.rightCanvas.resize(rr.width, rr.height);
      }
      this.renderMaps();
    });
  }

  private startRoutePulse(): void {
    const tick = () => {
      if (
        !window.matchMedia('(prefers-reduced-motion: reduce)').matches &&
        this.state.mode === 'trace' &&
        !this.state.isPlaying
      ) {
        this.renderMaps();
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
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

  private getDraggableAssignmentFor(isRightCanvas: boolean): TankAssignment | null {
    if (this.state.mode === 'compare' && this.state.planMode === 'teaching_3tank' && isRightCanvas) {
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
    const preview = previewTankTransfer(roofs, this.state.userAssignment, role, targetRoofId, 10, {
      runoffCoefficient: 0.9,
      tankCapacityM3: 40,
    });
    const ds = RAINFALL_DATASETS[this.state.rainfallDatasetId];
    const sim = simulateNetwork(this.state.sites, tankAssignmentToPlan(preview.nextAssignment), ds, false);
    return `Drop → ${preview.nextAssignment.primary}×2 + ${preview.nextAssignment.secondary}×1 · ${formatLitres(sim.totalCapturedOnceM3)} rain collected`;
  }

  private commitUserTankMove(role: TankRole, targetRoofId: RoofId, animateGlide: boolean): void {
    const prev = this.state.userAssignment;
    const next = transferTankGroup(prev, role, targetRoofId);
    this.state.armedMove = null;
    if (isSameLayout(prev, next)) {
      this.updateUI();
      return;
    }
    this.state.undoStack = [...this.state.undoStack.slice(-19), prev];
    this.state.userAssignment = next;
    if (animateGlide) this.animateTankMove(prev, next);
    else this.updateUI();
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
      if (p < 1) this.moveRafId = requestAnimationFrame(tick);
      else {
        this.moveRafId = null;
        this.state.tankMoveTransition = null;
        this.updateUI();
      }
    };
    this.moveRafId = requestAnimationFrame(tick);
  }

  private stopReplayTimer(): void {
    if (this.replayRafId !== null) {
      cancelAnimationFrame(this.replayRafId);
      this.replayRafId = null;
    }
    this.state.isPlaying = false;
  }

  private invalidateOptimizerSearch(clearResult = true): void {
    this.optimizerRequestId += 1;
    this.optimizerLoading = false;
    this.optimizerShowSkeleton = false;
    this.optimizerError = null;
    if (this.optimizerSkeletonTimer !== null) {
      window.clearTimeout(this.optimizerSkeletonTimer);
      this.optimizerSkeletonTimer = null;
    }
    if (clearResult) {
      this.optimizerResult = null;
      this.optimizerPreview = null;
    }
  }

  private togglePlay(): void {
    if (this.state.isPlaying) {
      this.stopReplayTimer();
      this.updateUI();
      return;
    }
    const ds = RAINFALL_DATASETS[this.state.rainfallDatasetId];
    if (this.state.pausedBeforeStorm2) {
      this.state.stepIndex = Math.min(ds.steps.length - 1, this.state.stepIndex + 1);
      this.state.stepProgress = 0;
    } else if (this.state.stepIndex >= ds.steps.length - 1) {
      this.state.stepIndex = 0;
      this.state.stepProgress = 0;
    } else if (this.state.stepProgress >= 1) {
      this.state.stepProgress = 0;
    }
    this.state.pausedBeforeStorm2 = false;
    this.state.isPlaying = true;
    this.updateUI();
    this.replayStartedAt = performance.now();
    this.replayStartProgress = this.state.stepProgress;
    this.scheduleNextTick();
  }

  private scheduleNextTick(): void {
    if (!this.state.isPlaying) return;
    const ds = RAINFALL_DATASETS[this.state.rainfallDatasetId];
    const tick = (now: number) => {
      if (!this.state.isPlaying) return;
      const progress = Math.min(1, this.replayStartProgress + (now - this.replayStartedAt) / 1400);
      this.state.stepProgress = window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ? progress >= 1 ? 1 : this.replayStartProgress
        : progress;
      this.renderMaps();
      if (this.state.stepProgress < 1) {
        this.replayRafId = requestAnimationFrame(tick);
        return;
      }
      this.replayRafId = null;
      const step = ds.steps[this.state.stepIndex];
      if (step.phase === 'dry' && this.state.stepIndex + 1 < ds.steps.length && ds.steps[this.state.stepIndex + 1].phase === 'storm2') {
        this.state.isPlaying = false;
        this.state.pausedBeforeStorm2 = true;
        this.updateUI();
        return;
      }
      const nextIdx = this.state.stepIndex + 1;
      if (nextIdx >= ds.steps.length) {
        this.state.isPlaying = false;
        this.updateUI();
        return;
      }
      this.state.stepIndex = nextIdx;
      this.state.stepProgress = 0;
      this.updateUI();
      this.replayStartedAt = performance.now();
      this.replayStartProgress = 0;
      this.scheduleNextTick();
    };
    this.replayRafId = requestAnimationFrame(tick);
  }

  private buildHoverTooltip(
    canvasSide: 'left' | 'right',
    x: number,
    y: number,
    hit: MapClickHit,
  ): { readonly canvasSide: 'left' | 'right'; readonly x: number; readonly y: number; readonly text: string } | null {
    if (!hit) return null;
    const active = this.getCurrentActivePlans();
    const ds = this.getActiveDataset();
    const plan = canvasSide === 'left' ? active.leftPlan : active.rightPlan;
    const sim = simulateNetwork(this.state.sites, plan, ds, this.state.gardenAvailable);
    const stepIdx = Math.min(this.state.stepIndex, ds.steps.length - 1);
    const step = sim.steps[stepIdx];

    if (hit.kind === 'tank') {
      const snap = step.sites[hit.roofId];
      const stored = snap.capacityM3 > 0
        ? `${formatLitreCountRounded(snap.endStoredM3, 1000)} of ${formatLitres(snap.capacityM3)} stored`
        : 'No tank installed';
      const reused = this.getActiveDataset().steps[stepIdx].phase === 'dry' && snap.reusedNowM3 > 0
        ? ` · ${formatLitres(snap.reusedNowM3)} reused between storms`
        : '';
      return { canvasSide, x, y, text: `Roof ${hit.roofId} tank · ${stored}${reused}` };
    }
    if (hit.kind === 'roof') {
      const site = this.state.sites[hit.roofId];
      const fp = this.geometry.footprints[hit.roofId];
      const snap = step.sites[hit.roofId];
      const storageTxt = snap.capacityM3 > 0
        ? ` · ${formatLitreCountRounded(snap.endStoredM3, 1000)} of ${formatLitres(snap.capacityM3)} stored`
        : '';
      const reusedTxt = this.getActiveDataset().steps[stepIdx].phase === 'dry' && snap.reusedNowM3 > 0
        ? ` · ${formatLitres(snap.reusedNowM3)} reused between storms`
        : '';
      return {
        canvasSide,
        x,
        y,
        text: `Roof ${hit.roofId} · ${site.areaM2.toLocaleString()} m² · visual height ~${fp.schematicHeightM.toFixed(1)} m${storageTxt}${reusedTxt}`,
      };
    }
    if (hit.kind === 'outlet') {
      const vol = hit.outletId === 'CB-61879' ? step.southBasinVolumeM3 : step.northOutletVolumeM3;
      const name = hit.outletId === 'CB-61879' ? this.geometry.blockDrainage.southBasinLabel : this.geometry.blockDrainage.northOutletLabel;
      return { canvasSide, x, y, text: `${name} · ${formatLitres(vol)} runoff reaching the drain` };
    }
    if (hit.kind === 'garden') {
      const g = step.garden;
      return {
        canvasSide,
        x,
        y,
        text: g.installed
          ? `Rain Garden G1 · ${formatLitres(g.endStoredM3)} of ${formatLitres(g.capacityM3)} stored`
          : 'Rain Garden Site G1 (180 m² · $32k est.)',
      };
    }
    if (hit.kind === 'paved') {
      return { canvasSide, x, y, text: `Paved Lot P1 · 6,400 m² · ${formatLitres(step.pavedGeneratedM3)} runoff generated` };
    }
    if (hit.kind === 'route') {
      const flowLabel = hit.route.kind === 'overflow' ? 'overflowed' : 'flowing along this route';
      return { canvasSide, x, y, text: `${hit.route.fromLabel} → ${hit.route.toLabel}: ${formatLitres(hit.route.volumeM3)} ${flowLabel}` };
    }
    return null;
  }

  private getActiveDataset() {
    if (this.state.mode === 'trace') {
      return {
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
      };
    }
    return RAINFALL_DATASETS[this.state.rainfallDatasetId];
  }

  private getCurrentActivePlans() {
    if (this.state.mode === 'trace') {
      const empty: RetrofitPlan = { controls: { A: 'none', B: 'none', C: 'none', D: 'none' }, installRainGarden: false };
      return {
        leftLabel: 'Existing Block (No retrofit)',
        rightLabel: 'Existing Block',
        leftPlan: empty,
        rightPlan: empty,
      };
    }

    if (this.state.planMode === 'teaching_3tank') {
      const userAssign = this.reconcileUserAssignment() ?? { primary: 'C', secondary: 'B' };
      return {
        leftLabel: `Layout 1 (${`C×2 + D×1`})`,
        rightLabel: `Layout 2 (${userAssign.primary}×2 + ${userAssign.secondary}×1)`,
        leftPlan: tankAssignmentToPlan({ primary: 'C', secondary: 'D' }),
        rightPlan: tankAssignmentToPlan(userAssign),
      };
    }

    return {
      leftLabel: 'Existing block',
      rightLabel: 'Proposed retrofit',
      leftPlan: { controls: { A: 'none', B: 'none', C: 'none', D: 'none' }, installRainGarden: false } as RetrofitPlan,
      rightPlan: this.optimizerPreview?.plan ?? this.state.mixedPlan,
    };
  }

  private updateUI(): void {
    this.modeCompareBtn.classList.toggle('mode-btn--active', this.state.mode === 'compare');
    this.modeTraceBtn.classList.toggle('mode-btn--active', this.state.mode === 'trace');
    this.citySelect.value = this.state.cityId;
    this.rainSelect.value = this.state.rainfallDatasetId;
    this.keyBtn.classList.toggle('btn--active', this.state.utilityPanel === 'key');
    this.advBtn.classList.toggle('btn--active', this.state.utilityPanel === 'advanced');
    this.compareOtherBtn.classList.toggle('btn--active', this.state.utilityPanel === 'leaderboard');
    this.root.querySelector('#btn-find-best-plan')?.classList.toggle('btn--active', this.state.utilityPanel === 'optimizer');

    const isDual = this.state.mode === 'compare';
    this.mapsRowEl.classList.toggle('maps-row--dual', isDual);
    this.rightCardEl.hidden = !isDual;

    // Mobile single-map toggle visibility
    if (isDual) {
      this.leftCardEl.classList.toggle('map-card--mobile-hidden', this.state.mobileSide !== 'left');
      this.rightCardEl.classList.toggle('map-card--mobile-hidden', this.state.mobileSide !== 'right');
    } else {
      this.leftCardEl.classList.remove('map-card--mobile-hidden');
    }

    this.renderHeroBar();
    this.renderTimelineBar();
    this.renderCardHeaders();
    this.renderInspectorDrawer();
    this.renderUtilityDrawer();
    this.renderMaps();
  }

  private renderHeroBar(): void {
    const ds = this.getActiveDataset();
    const active = this.getCurrentActivePlans();
    const stepIdx = Math.min(this.state.stepIndex, ds.steps.length - 1);

    if (this.state.mode === 'trace') {
      const sim = simulateNetwork(this.state.sites, active.leftPlan, ds, false);
      const step = sim.steps[0];
      const isSouth = this.state.selectedOutletId === 'CB-61879';
      const vol = isSouth ? step.southBasinVolumeM3 : step.northOutletVolumeM3;
      const label = isSouth ? this.geometry.blockDrainage.southBasinLabel : this.geometry.blockDrainage.northOutletLabel;
      const area = isSouth
        ? this.state.sites.B.areaM2 + this.state.sites.C.areaM2 + this.state.sites.D.areaM2 + 6400
        : this.state.sites.A.areaM2 + this.state.sites.B.areaM2 + this.state.sites.C.areaM2 + this.state.sites.D.areaM2 + 6400;

      // Single prominent spot for runoff reaching selected drain on Trace
      this.heroBarEl.innerHTML = `
        <div class="hero-context">
          <div class="hero-question">${formatLitres(vol)} runoff reaching ${label}</div>
          <div class="hero-sub">Upstream area: <strong>${area.toLocaleString()} m²</strong> · <em>Assumed connections &amp; ${this.state.traceRainfallMm} mm modeled storm</em></div>
        </div>
      `;
      return;
    }

    const leftSim = simulateNetwork(this.state.sites, active.leftPlan, ds, this.state.gardenAvailable);
    const rightSim = simulateNetwork(this.state.sites, active.rightPlan, ds, this.state.gardenAvailable);
    const leftStep = leftSim.steps[stepIdx];
    const rightStep = rightSim.steps[stepIdx];
    const isThreeTank = this.state.planMode === 'teaching_3tank';
    const diff = isThreeTank
      ? rightStep.cumulativeCapturedOnceM3 - leftStep.cumulativeCapturedOnceM3
      : leftStep.cumulativeOutletM3 - rightStep.cumulativeOutletM3;
    const cityLabel = CITIES[this.state.cityId].name;
    const phase = ds.steps[stepIdx].phase;
    const phaseLabel = phase === 'dry' ? 'Dry gap' : phase === 'storm1' ? 'Storm 1' : phase === 'storm2' ? 'Storm 2' : 'Storm 3';
    const firstLayout = isThreeTank ? 'Layout 1' : 'Existing block';
    const secondLayout = isThreeTank ? 'Layout 2' : 'Proposed retrofit';
    const headline = this.state.pausedBeforeStorm2
      ? `Before Storm 2: ${firstLayout} has room for ${formatLitresRounded(tankRoomM3(leftStep), 1000)} · ${secondLayout} has room for ${formatLitresRounded(tankRoomM3(rightStep), 1000)}`
      : isThreeTank
        ? `${diff >= 0 ? secondLayout : firstLayout} leads: ${formatLitres(Math.abs(diff))} more rain collected`
        : `${diff >= 0 ? secondLayout : firstLayout}: ${formatLitres(Math.abs(diff))} less runoff reaching the drain`;
    const context = `${cityLabel} (${CITIES[this.state.cityId].blockLabel}) · ${this.state.pausedBeforeStorm2 ? 'Dry gap pause' : `${phaseLabel} cumulative`}`;

    this.heroBarEl.innerHTML = `
      <div class="hero-context">
        <div class="hero-question">${headline}</div>
        <div class="hero-sub">${context}</div>
      </div>
    `;
  }

  private renderTimelineBar(): void {
    if (this.state.mode === 'trace') {
      const isSouth = this.state.selectedOutletId === 'CB-61879';
      this.timelineBarEl.innerHTML = `
        <div class="timeline-left">
          <button type="button" id="tl-cb" class="btn ${isSouth ? 'btn--active' : ''}">${this.geometry.blockDrainage.southBasinLabel}</button>
          <button type="button" id="tl-one" class="btn ${!isSouth ? 'btn--active' : ''}">${this.geometry.blockDrainage.northOutletLabel}</button>
          <label class="select-inline">Storm depth
            <input id="tl-trace-rain" type="range" min="0" max="40" step="1" value="${this.state.traceRainfallMm}" style="width:120px;accent-color:var(--teal-dark);" />
            <span>${this.state.traceRainfallMm} mm</span>
          </label>
        </div>
        <button type="button" id="tl-back-compare" class="btn btn--primary">← Back to Compare plans</button>
      `;
      this.timelineBarEl.querySelector('#tl-cb')?.addEventListener('click', () => {
        this.state.selectedOutletId = 'CB-61879';
        this.updateUI();
      });
      this.timelineBarEl.querySelector('#tl-one')?.addEventListener('click', () => {
        this.state.selectedOutletId = 'OUTLET-NE';
        this.updateUI();
      });
      this.timelineBarEl.querySelector('#tl-trace-rain')?.addEventListener('input', (e) => {
        this.state.traceRainfallMm = Number((e.target as HTMLInputElement).value);
        this.updateUI();
      });
      this.timelineBarEl.querySelector('#tl-back-compare')?.addEventListener('click', () => {
        this.state.mode = 'compare';
        this.updateUI();
        this.triggerResize();
      });
      return;
    }

    const ds = RAINFALL_DATASETS[this.state.rainfallDatasetId];
    const stepIdx = Math.min(this.state.stepIndex, ds.steps.length - 1);
    const currentStep = ds.steps[stepIdx];
    const playText = this.state.isPlaying ? 'Pause' : this.state.pausedBeforeStorm2 ? 'Run Storm 2' : 'Play';

    const layoutPicker =
      this.state.planMode === 'teaching_3tank'
        ? `<div class="layout-picker"><button type="button" id="tl-undo" class="btn" ${this.state.undoStack.length === 0 ? 'disabled' : ''}>Undo</button></div>`
        : '';

    this.timelineBarEl.innerHTML = `
      <button type="button" id="tl-play" class="btn btn--primary">${playText}</button>
      <div class="timeline-steps" role="group" aria-label="Storm timeline step">
        <button type="button" id="tl-prev" class="step-arrow-btn" aria-label="Previous storm step" ${stepIdx <= 0 ? 'disabled' : ''}>◀</button>
        <span class="step-current-label">${currentStep.label} (${stepIdx + 1}/${ds.steps.length})</span>
        <button type="button" id="tl-next" class="step-arrow-btn" aria-label="Next storm step" ${stepIdx >= ds.steps.length - 1 ? 'disabled' : ''}>▶</button>
      </div>
      <label class="timeline-scrub" aria-label="Scrub storm sequence">
        <input id="tl-scrub" type="range" min="0" max="${ds.steps.length - 1}" step="0.01" value="${Math.min(ds.steps.length - 1, stepIdx + this.state.stepProgress)}" />
      </label>
      ${layoutPicker}
      <div class="mobile-map-toggle" role="group" aria-label="Mobile map selector">
        <button type="button" id="mob-left" class="mode-btn ${this.state.mobileSide === 'left' ? 'mode-btn--active' : ''}">${this.state.planMode === 'mixed_budget' ? 'Existing block' : 'Layout 1'}</button>
        <button type="button" id="mob-right" class="mode-btn ${this.state.mobileSide === 'right' ? 'mode-btn--active' : ''}">${this.state.planMode === 'mixed_budget' ? 'Proposed retrofit' : 'Layout 2'}</button>
      </div>
    `;

    this.timelineBarEl.querySelector('#tl-play')?.addEventListener('click', () => this.togglePlay());
    this.timelineBarEl.querySelector('#tl-scrub')?.addEventListener('input', (event) => {
      this.stopReplayTimer();
      const scrubPosition = Number((event.target as HTMLInputElement).value);
      this.state.stepIndex = Math.min(ds.steps.length - 1, Math.floor(scrubPosition));
      this.state.stepProgress = scrubPosition >= ds.steps.length - 1 ? 1 : scrubPosition - this.state.stepIndex;
      this.state.pausedBeforeStorm2 = false;
      this.renderMaps();
    });
    this.timelineBarEl.querySelector('#tl-scrub')?.addEventListener('change', () => {
      this.updateUI();
    });
    this.timelineBarEl.querySelector('#tl-prev')?.addEventListener('click', () => {
      this.stopReplayTimer();
      this.state.stepIndex = Math.max(0, stepIdx - 1);
      this.state.stepProgress = 1;
      this.state.pausedBeforeStorm2 = false;
      this.updateUI();
    });
    this.timelineBarEl.querySelector('#tl-next')?.addEventListener('click', () => {
      this.stopReplayTimer();
      this.state.stepIndex = Math.min(ds.steps.length - 1, stepIdx + 1);
      this.state.stepProgress = 1;
      this.state.pausedBeforeStorm2 = false;
      this.updateUI();
    });

    this.timelineBarEl.querySelector('#tl-undo')?.addEventListener('click', () => {
      if (this.state.undoStack.length === 0) return;
      const prev = this.state.undoStack[this.state.undoStack.length - 1];
      this.state.undoStack = this.state.undoStack.slice(0, -1);
      const cur = this.state.userAssignment;
      this.state.userAssignment = prev;
      this.animateTankMove(cur, prev);
    });
    this.timelineBarEl.querySelector('#mob-left')?.addEventListener('click', () => {
      this.state.mobileSide = 'left';
      this.updateUI();
      this.triggerResize();
    });
    this.timelineBarEl.querySelector('#mob-right')?.addEventListener('click', () => {
      this.state.mobileSide = 'right';
      this.updateUI();
      this.triggerResize();
    });
  }

  private renderCardHeaders(): void {
    const ds = this.getActiveDataset();
    const active = this.getCurrentActivePlans();
    const stepIdx = Math.min(this.state.stepIndex, ds.steps.length - 1);

    const leftSim = simulateNetwork(this.state.sites, active.leftPlan, ds, this.state.gardenAvailable);
    const leftStep = leftSim.steps[stepIdx];

    if (this.state.mode === 'trace') {
      this.leftHeadEl.innerHTML = `
        <div class="map-tag">
          <span class="map-tag-title">${CITIES[this.state.cityId].name} · ${this.state.traceRainfallMm} mm modeled storm</span>
        </div>
      `;
      return;
    }

    const rightSim = simulateNetwork(this.state.sites, active.rightPlan, ds, this.state.gardenAvailable);
    const rightStep = rightSim.steps[stepIdx];

    const leftBlocks =
      this.state.planMode === 'teaching_3tank'
        ? `Layout 1 ${renderLayoutBlocks({ primary: 'C', secondary: 'D' })}`
        : 'Existing block';
    const rightBlocks =
      this.state.planMode === 'teaching_3tank'
        ? `Layout 2 ${renderLayoutBlocks(this.reconcileUserAssignment() ?? { primary: 'C', secondary: 'B' })}`
        : 'Proposed retrofit';

    const leftMetric = this.state.pausedBeforeStorm2
      ? `Room for ${formatLitresRounded(tankRoomM3(leftStep), 1000)} before Storm 2`
      : this.state.planMode === 'teaching_3tank'
        ? `${formatLitres(leftStep.cumulativeCapturedOnceM3)} rain collected`
        : `${formatLitres(leftStep.cumulativeOutletM3)} runoff reaching drain`;
    const rightMetric = this.state.pausedBeforeStorm2
      ? `Room for ${formatLitresRounded(tankRoomM3(rightStep), 1000)} before Storm 2`
      : this.state.planMode === 'teaching_3tank'
        ? `${formatLitres(rightStep.cumulativeCapturedOnceM3)} rain collected`
        : `${formatLitres(rightStep.cumulativeOutletM3)} runoff reaching drain`;

    this.leftHeadEl.innerHTML = `
      <div class="map-tag">
        <span class="map-tag-title">${leftBlocks}</span>
        <span class="map-tag-metrics">
          <span class="metric-teal">${leftMetric}</span>
        </span>
      </div>
    `;
    this.rightHeadEl.innerHTML = `
      <div class="map-tag">
        <span class="map-tag-title">${rightBlocks}</span>
        <span class="map-tag-metrics">
          <span class="metric-teal">${rightMetric}</span>
        </span>
      </div>
    `;
  }

  private renderInspectorDrawer(): void {
    const sel = this.state.selection;
    if (!sel) {
      this.inspectorDrawerEl.hidden = true;
      return;
    }
    this.inspectorDrawerEl.hidden = false;
    const ds = this.getActiveDataset();
    const active = this.getCurrentActivePlans();
    const sim = simulateNetwork(this.state.sites, active.rightPlan, ds, this.state.gardenAvailable);
    const stepSnap = sim.steps[Math.min(this.state.stepIndex, ds.steps.length - 1)];

    if (sel.kind === 'outlet') {
      const isSouth = sel.outletId === 'CB-61879';
      this.inspectorDrawerEl.innerHTML = `
        <div class="drawer-head">
          <div>
            <h2 class="drawer-title">${isSouth ? this.geometry.blockDrainage.southBasinLabel : this.geometry.blockDrainage.northOutletLabel}</h2>
            <div class="drawer-sub">${isSouth ? this.geometry.blockDrainage.southBasinElevM === null ? 'Modeled drainage' : `Mapped drain · Elev. ${this.geometry.blockDrainage.southBasinElevM.toFixed(2)} m` : this.geometry.blockDrainage.northOutletElevM === null ? 'Modeled block outlet' : `Mapped outlet · Elev. ${this.geometry.blockDrainage.northOutletElevM.toFixed(2)} m`}</div>
          </div>
          <button type="button" id="dr-close" class="close-btn">×</button>
        </div>
        <div><strong>Step runoff reaching drain:</strong> ${formatLitres(isSouth ? stepSnap.southBasinVolumeM3 : stepSnap.northOutletVolumeM3)}</div>
        <div><strong>Cumulative runoff reaching drain:</strong> ${formatLitres(isSouth ? sim.totalSouthBasinM3 : sim.totalOutletM3)}</div>
        <div class="drawer-note"><em>Surface paths follow slope contours; roof-to-pipe links are assumed.</em></div>
      `;
    } else if (sel.kind === 'route') {
      const r = sel.route;
      const elevationForNode = (nodeId: string): number | null => {
        if (nodeId === 'CB-61879') return this.geometry.blockDrainage.southBasinElevM;
        if (nodeId === 'OUTLET-NE') return this.geometry.blockDrainage.northOutletElevM;
        return null;
      };
      const fromElevation = elevationForNode(r.fromNodeId);
      const toElevation = elevationForNode(r.toNodeId);
      const elevationDrop = fromElevation !== null && toElevation !== null ? fromElevation - toElevation : null;
      this.inspectorDrawerEl.innerHTML = `
        <div class="drawer-head">
          <div>
            <h2 class="drawer-title">${r.fromLabel} → ${r.toLabel}</h2>
            <div class="drawer-sub">${r.kind.replace('_', ' ')} · ${r.evidenceType.replace('_', ' ')}</div>
          </div>
          <button type="button" id="dr-close" class="close-btn">×</button>
        </div>
        <div><strong>Water flowing along this route:</strong> ${formatLitres(r.volumeM3)}</div>
        ${r.kind === 'overflow' ? `<div><strong>Overflow:</strong> ${formatLitres(r.volumeM3)} overflowed</div>` : ''}
        ${elevationDrop !== null ? `<div><strong>Elevation drop:</strong> ${elevationDrop.toFixed(2)} m</div>` : ''}
        <div class="drawer-note">${r.evidenceLabel}</div>
      `;
    } else if (sel.kind === 'paved') {
      this.inspectorDrawerEl.innerHTML = `
        <div class="drawer-head">
          <div><h2 class="drawer-title">Paved Lot P1</h2><div class="drawer-sub">6,400 m² · C = 0.85</div></div>
          <button type="button" id="dr-close" class="close-btn">×</button>
        </div>
        <div><strong>Runoff generated:</strong> ${formatLitres(stepSnap.pavedGeneratedM3)}</div>
        <div><strong>Runoff sent to Garden G1:</strong> ${formatLitres(stepSnap.pavedToGardenM3)}</div>
      `;
    } else if (sel.kind === 'garden') {
      const g = stepSnap.garden;
      this.inspectorDrawerEl.innerHTML = `
        <div class="drawer-head">
          <div><h2 class="drawer-title">Rain Garden G1</h2><div class="drawer-sub">180 m² · ${formatLitres(RAIN_GARDEN_SPEC.usableStorageM3)} storage capacity</div></div>
          <button type="button" id="dr-close" class="close-btn">×</button>
        </div>
        <div><strong>Status:</strong> ${g.installed ? 'Installed' : 'Candidate site'}</div>
        <div><strong>Stored:</strong> ${formatLitres(g.endStoredM3)} · <strong>Soaked into the ground:</strong> ${formatLitres(g.infiltratedNowM3)}</div>
        ${g.overflowNowM3 > 0 ? `<div><strong>Water that overflowed:</strong> ${formatLitres(g.overflowNowM3)} overflowed</div>` : ''}
        <div class="drawer-note"><em>Est. $${RAIN_GARDEN_SPEC.upfrontEstimateUsd.toLocaleString()} upfront · ~$${RAIN_GARDEN_SPEC.annualOmEstimateUsd.toLocaleString()}/yr upkeep</em></div>
      `;
    } else {
      const roofId = sel.roofId;
      const site = this.state.sites[roofId];
      const fp = this.geometry.footprints[roofId];
      const snap = stepSnap.sites[roofId];
      const gen = Math.max(0.001, snap.generatedM3);
      const capW = (snap.capturedNowM3 / gen) * 100;
      const bypW = (snap.bypassM3 / gen) * 100;
      const ovfW = (snap.overflowNowM3 / gen) * 100;

      const ctrlRow =
        this.state.planMode === 'mixed_budget'
          ? `<div class="drawer-row"><label>Cistern</label><select id="dr-ctrl">
              <option value="none" ${this.state.mixedPlan.controls[roofId] === 'none' ? 'selected' : ''}>None</option>
              <option value="cistern_20" ${this.state.mixedPlan.controls[roofId] === 'cistern_20' ? 'selected' : ''}>20,000 L capacity ($28k)</option>
              <option value="cistern_40" ${this.state.mixedPlan.controls[roofId] === 'cistern_40' ? 'selected' : ''}>40,000 L capacity ($46k)</option>
              <option value="cistern_80" ${this.state.mixedPlan.controls[roofId] === 'cistern_80' ? 'selected' : ''}>80,000 L capacity ($84k)</option>
            </select></div>`
          : '';

      this.inspectorDrawerEl.innerHTML = `
        <div class="drawer-head">
          <div>
            <h2 class="drawer-title">Roof ${roofId} · ${CONTROL_CATALOG[active.rightPlan.controls[roofId]].shortLabel}</h2>
            <div class="drawer-sub">ID ${site.objectId} · ${site.areaM2.toLocaleString()} m² · ~${fp.schematicHeightM.toFixed(1)} m</div>
          </div>
          <button type="button" id="dr-close" class="close-btn">×</button>
        </div>
        <div class="flow-box">
          <div class="drawer-row"><strong>Step runoff generated</strong><span>${formatLitres(snap.generatedM3)}</span></div>
          <div class="flow-bar">
            <div style="width:${capW.toFixed(1)}%;background:var(--teal)"></div>
            <div style="width:${bypW.toFixed(1)}%;background:var(--amber)"></div>
            <div style="width:${ovfW.toFixed(1)}%;background:var(--amber-dark)"></div>
          </div>
          <div class="flow-legend">
            <span>Stored <strong>${formatLitreCountRounded(snap.endStoredM3, 1000)} of ${formatLitres(snap.capacityM3)}</strong></span>
            <span>Reused between storms <strong>${formatLitres(snap.reusedNowM3)}</strong></span>
            <span>Room left <strong>${formatLitresRounded(snap.freeCapacityM3, 1000)}</strong></span>
          </div>
          <div class="drawer-row"><strong>Water that overflowed</strong><span>${snap.overflowNowM3 > 0 ? `${formatLitres(snap.overflowNowM3)} overflowed` : 'None overflowed'}</span></div>
        </div>
        ${ctrlRow}
        <div class="drawer-row"><label>Connected</label><input id="dr-share" type="range" min="0" max="100" step="1" value="${Math.round(site.connectableShare * 100)}" /><strong>${Math.round(site.connectableShare * 100)}%</strong></div>
        <div class="drawer-row"><label>Daily reuse</label><input id="dr-reuse" type="range" min="0" max="10000" step="500" value="${cubicMetresToLitres(site.dailyReuseM3)}" /><strong>${formatLitres(site.dailyReuseM3)}/day</strong></div>
        <label class="drawer-row" style="justify-content:flex-start;cursor:pointer;"><input id="dr-avail" type="checkbox" ${site.available ? 'checked' : ''} /><span>Available for installation</span></label>
        <div class="drawer-note"><em>${site.unknownsNote}</em></div>
      `;

      this.inspectorDrawerEl.querySelector('#dr-ctrl')?.addEventListener('change', (e) => {
        this.state.mixedPlan = {
          ...this.state.mixedPlan,
          controls: { ...this.state.mixedPlan.controls, [roofId]: (e.target as HTMLSelectElement).value as ControlOptionId },
        };
        this.updateUI();
      });
      this.inspectorDrawerEl.querySelector('#dr-share')?.addEventListener('input', (e) => {
        this.state.sites = { ...this.state.sites, [roofId]: { ...site, connectableShare: Number((e.target as HTMLInputElement).value) / 100 } };
        this.updateUI();
      });
      this.inspectorDrawerEl.querySelector('#dr-reuse')?.addEventListener('input', (e) => {
        this.invalidateOptimizerSearch();
        this.state.sites = { ...this.state.sites, [roofId]: { ...site, dailyReuseM3: litresToCubicMetres(Number((e.target as HTMLInputElement).value)) } };
        this.updateUI();
      });
      this.inspectorDrawerEl.querySelector('#dr-avail')?.addEventListener('change', (e) => {
        this.invalidateOptimizerSearch();
        this.state.sites = { ...this.state.sites, [roofId]: { ...site, available: (e.target as HTMLInputElement).checked } };
        this.updateUI();
      });
    }

    this.inspectorDrawerEl.querySelector('#dr-close')?.addEventListener('click', () => {
      this.state.selection = null;
      this.updateUI();
    });
  }

  private startBestPlanSearch(): void {
    this.invalidateOptimizerSearch();
    this.optimizerLoading = true;
    this.optimizerTestedCount = 0;
    this.optimizerError = null;
    const requestId = this.optimizerRequestId;
    this.updateOptimizerDrawerStatus();
    this.optimizerSkeletonTimer = window.setTimeout(() => {
      if (this.optimizerLoading && requestId === this.optimizerRequestId) {
        this.optimizerShowSkeleton = true;
        this.updateOptimizerDrawerStatus();
      }
    }, 180);

    if (!this.optimizerWorker) {
      this.optimizerWorker = new Worker(new URL('../model/optimizer.worker.ts', import.meta.url), { type: 'module' });
      this.optimizerWorker.onmessage = (event: MessageEvent) => {
        const message = event.data as
          | { readonly type: 'progress'; readonly requestId: number; readonly testedCount: number }
          | { readonly type: 'result'; readonly requestId: number; readonly result: PlanSearchResult };
        if (message.requestId !== this.optimizerRequestId) return;
        if (message.type === 'progress') {
          this.optimizerTestedCount = message.testedCount;
          const countEl = this.utilityDrawerEl.querySelector('#optimizer-progress-count');
          if (countEl) {
            countEl.textContent = `${message.testedCount.toLocaleString()} plans tested`;
          }
          return;
        }
        this.optimizerLoading = false;
        this.optimizerShowSkeleton = false;
        this.optimizerTestedCount = message.result.testedCount;
        this.optimizerResult = message.result;
        this.optimizerPreview = message.result.winner;
        if (this.optimizerSkeletonTimer !== null) {
          window.clearTimeout(this.optimizerSkeletonTimer);
          this.optimizerSkeletonTimer = null;
        }
        if (message.result.winner) {
          this.state.planMode = 'mixed_budget';
          this.state.stepIndex = 0;
          this.state.stepProgress = 0;
          this.state.pausedBeforeStorm2 = false;
          this.state.isPlaying = true;
          this.renderHeroBar();
          this.renderTimelineBar();
          this.renderCardHeaders();
          this.renderInspectorDrawer();
          this.updateOptimizerDrawerStatus();
          this.renderMaps();
          this.replayStartedAt = performance.now();
          this.replayStartProgress = 0;
          this.scheduleNextTick();
        } else {
          this.updateOptimizerDrawerStatus();
        }
      };
      this.optimizerWorker.onerror = () => {
        if (!this.optimizerLoading) return;
        this.optimizerLoading = false;
        this.optimizerShowSkeleton = false;
        this.optimizerError = 'Plan search failed. Check the selected budget and site constraints, then try again.';
        this.updateOptimizerDrawerStatus();
      };
    }

    this.optimizerWorker.postMessage({
      requestId,
      sites: this.state.sites,
      dataset: this.getActiveDataset(),
      budgetUsd: this.state.budgetUsd,
      gardenAvailable: this.state.gardenAvailable,
      goal: this.optimizerGoal,
      targetM3: this.optimizerGoal === 'cost_target' ? this.optimizerTargetM3 : null,
    });
  }

  private renderOptimizerStatusHtml(): string {
    const winner = this.optimizerResult?.winner ?? null;
    const placements = winner
      ? ['A', 'B', 'C', 'D'].flatMap((roofId) => {
          const control = winner.plan.controls[roofId as RoofId];
          return control === 'none' ? [] : [`${roofId}: ${CONTROL_CATALOG[control].shortLabel}`];
        }).concat(winner.plan.installRainGarden ? ['Rain Garden G1'] : [])
      : [];
    const reason = this.optimizerGoal === 'least_runoff'
      ? 'Lowest modeled runoff to the outlet among feasible layouts; ties favor reuse, then lower cost.'
      : this.optimizerGoal === 'most_reused'
        ? 'Highest modeled reuse among feasible layouts; ties favor lower outlet runoff, then lower cost.'
        : `Lowest upfront cost among layouts that reduce runoff reaching the drain by at least ${formatLitres(this.optimizerTargetM3)}.`;

    return `
      ${this.optimizerLoading ? `
        <div class="optimizer-loading" aria-live="polite">
          <strong>Testing retrofit layouts…</strong>
          <span id="optimizer-progress-count">${this.optimizerTestedCount > 0 ? `${this.optimizerTestedCount.toLocaleString()} plans tested` : 'Evaluating the selected storm and available sites'}</span>
          ${this.optimizerShowSkeleton ? `<div class="optimizer-skeleton-card" aria-hidden="true"><i></i><i></i><div><i></i><i></i><i></i></div></div>` : ''}
        </div>` : ''}
      ${this.optimizerError ? `<div class="optimizer-warning" role="alert">${this.optimizerError}</div>` : ''}
      ${this.optimizerResult && !winner ? `<div class="optimizer-warning" role="status">No layout meets that target within the selected budget. The maximum modeled runoff reduction is ${formatLitres(this.optimizerResult.maximumRunoffReductionM3)}.</div>` : ''}
      ${winner && this.optimizerResult ? `
        <section class="optimizer-result" aria-live="polite">
          <div class="optimizer-result-kicker">Best of the modeled options evaluated · ${this.optimizerResult.testedCount.toLocaleString()} plans</div>
          <h3>${this.optimizerGoal === 'least_runoff' ? `${formatLitres(this.optimizerResult.runoffReductionM3 ?? 0)} less runoff reaching the drain` : this.optimizerGoal === 'most_reused' ? `${formatLitres(winner.totalReusedM3)} water reused` : `Target met: ${formatLitres(this.optimizerResult.runoffReductionM3 ?? 0)} less runoff reaching the drain`}</h3>
          <div class="optimizer-metrics">
            <div><span>Upfront cost</span><strong>$${winner.upfrontEstimateUsd.toLocaleString()}</strong></div>
            <div><span>Runoff reduction</span><strong>${formatLitres(this.optimizerResult.runoffReductionM3 ?? 0)}</strong></div>
            <div><span>Water reused</span><strong>${formatLitres(winner.totalReusedM3)}</strong></div>
          </div>
          <div><strong>Recommended placements:</strong> ${placements.join(' · ') || 'No retrofit'}</div>
          <p>${reason}</p>
          <div class="drawer-note">The proposed layout is shown on the right map. Motion follows modeled paths; movement between calculated states is illustrative.</div>
          <button type="button" id="optimizer-apply" class="btn btn--primary">Apply &amp; replay</button>
        </section>` : ''}
    `;
  }

  private bindOptimizerStatusEvents(): void {
    const winner = this.optimizerResult?.winner ?? null;
    this.utilityDrawerEl.querySelector('#optimizer-apply')?.addEventListener('click', () => {
      if (!winner) return;
      this.stopReplayTimer();
      this.state.mixedPlan = winner.plan;
      this.optimizerPreview = null;
      this.optimizerResult = null;
      this.state.planMode = 'mixed_budget';
      this.state.stepIndex = 0;
      this.state.stepProgress = 0;
      this.state.pausedBeforeStorm2 = false;
      this.state.isPlaying = true;
      this.updateUI();
      this.replayStartedAt = performance.now();
      this.replayStartProgress = 0;
      this.scheduleNextTick();
    });
  }

  private updateOptimizerDrawerStatus(): void {
    if (this.state.utilityPanel !== 'optimizer') return;
    const statusArea = this.utilityDrawerEl.querySelector('#optimizer-status-area');
    const runBtn = this.utilityDrawerEl.querySelector<HTMLButtonElement>('#optimizer-run');
    if (!statusArea || !runBtn) {
      this.renderUtilityDrawer();
      return;
    }
    runBtn.disabled = this.optimizerLoading;
    runBtn.textContent = this.optimizerLoading ? 'Testing layouts…' : 'Run search';
    statusArea.innerHTML = this.renderOptimizerStatusHtml();
    this.bindOptimizerStatusEvents();
  }

  private renderUtilityDrawer(): void {
    const panel = this.state.utilityPanel;
    if (!panel) {
      this.utilityDrawerEl.hidden = true;
      return;
    }
    this.utilityDrawerEl.hidden = false;

    if (panel !== 'optimizer') {
      delete this.utilityDrawerEl.dataset.optimizerKey;
    }

    if (panel === 'key') {
      const city = CITIES[this.state.cityId];
      this.utilityDrawerEl.innerHTML = `
        <div class="drawer-head">
          <h2 class="drawer-title">Map key &amp; data</h2>
          <button type="button" id="ut-close" class="close-btn">×</button>
        </div>
        <div><span class="key-swatch" style="background:#0d9488"></span><strong>Teal:</strong> Roofs with tanks, stored water, captured flow</div>
        <div><span class="key-swatch" style="background:#d97706"></span><strong>Amber:</strong> Uncaptured runoff, bypass &amp; overflow</div>
        <div><span class="key-swatch" style="background:#16a34a"></span><strong>Green:</strong> Rain garden (G1)</div>
        <div class="drawer-note">
          <strong>Route evidence:</strong> Solid = mapped asset · Dashed = terrain-inferred slope · Dotted = <em>assumed roof connection</em>.<br/><br/>
          <strong>Terrain source:</strong> <a href="${city.terrainSourceUrl}" target="_blank" rel="noreferrer noopener">${city.terrainSourceLabel}</a><br/>
          <strong>${city.name} source:</strong> <a href="${city.sourceUrl}" target="_blank" rel="noreferrer noopener">${city.sourceLabel}</a>
        </div>
      `;
    } else if (panel === 'advanced') {
      this.utilityDrawerEl.innerHTML = `
        <div class="drawer-head">
          <h2 class="drawer-title">Edit assumptions</h2>
          <button type="button" id="ut-close" class="close-btn">×</button>
        </div>
        <section class="manual-layout-settings" aria-labelledby="manual-layout-title">
          <h3 id="manual-layout-title">Manual layout</h3>
          <div class="drawer-row">
            <button type="button" id="adv-3tank" class="btn ${this.state.planMode === 'teaching_3tank' ? 'btn--active' : ''}" aria-pressed="${this.state.planMode === 'teaching_3tank'}">Three tanks</button>
            <button type="button" id="adv-mixed" class="btn ${this.state.planMode === 'mixed_budget' ? 'btn--active' : ''}" aria-pressed="${this.state.planMode === 'mixed_budget'}">Custom retrofit</button>
          </div>
          <div class="reuse-assumption">
            <div class="drawer-row"><label for="adv-b-reuse">Roof B water reuse</label><strong>${formatLitres(this.state.sites.B.dailyReuseM3)}/day</strong></div>
            <input id="adv-b-reuse" type="range" min="0" max="10000" step="500" value="${cubicMetresToLitres(this.state.sites.B.dailyReuseM3)}" aria-describedby="adv-b-reuse-help" />
            <p id="adv-b-reuse-help">How much stored rainwater Roof B can use each day between storms.</p>
          </div>
          <button type="button" id="adv-garden" class="btn" aria-pressed="${this.state.mixedPlan.installRainGarden}">${this.state.mixedPlan.installRainGarden ? '✓ Rain Garden G1' : '+ Rain Garden G1'}</button>
          <button type="button" id="adv-reset" class="btn">Reset to defaults</button>
        </section>
      `;

      this.utilityDrawerEl.querySelector('#adv-3tank')?.addEventListener('click', () => {
        this.state.planMode = 'teaching_3tank';
        this.updateUI();
      });
      this.utilityDrawerEl.querySelector('#adv-mixed')?.addEventListener('click', () => {
        this.state.planMode = 'mixed_budget';
        this.updateUI();
      });
      this.utilityDrawerEl.querySelector('#adv-b-reuse')?.addEventListener('input', (e) => {
        this.invalidateOptimizerSearch();
        this.state.sites = { ...this.state.sites, B: { ...this.state.sites.B, dailyReuseM3: litresToCubicMetres(Number((e.target as HTMLInputElement).value)) } };
        this.updateUI();
      });
      this.utilityDrawerEl.querySelector('#adv-garden')?.addEventListener('click', () => {
        this.state.planMode = 'mixed_budget';
        this.state.mixedPlan = { ...this.state.mixedPlan, installRainGarden: !this.state.mixedPlan.installRainGarden };
        this.updateUI();
      });
      this.utilityDrawerEl.querySelector('#adv-reset')?.addEventListener('click', () => {
        this.stopReplayTimer();
        this.invalidateOptimizerSearch();
        this.state.sites = createDefaultSiteConfigs(this.state.cityId);
        this.state.planMode = 'teaching_3tank';
        this.state.userAssignment = { primary: 'C', secondary: 'B' };
        this.state.undoStack = [];
        this.state.mixedPlan = {
          controls: { A: 'none', B: 'cistern_40', C: 'cistern_40', D: 'none' },
          installRainGarden: true,
        };
        this.state.gardenAvailable = true;
        this.state.budgetUsd = 130000;
        this.state.stepIndex = 0;
        this.state.stepProgress = 1;
        this.state.pausedBeforeStorm2 = false;
        this.state.camera = { ...DEFAULT_CAMERA };
        this.updateUI();
      });
    } else if (panel === 'optimizer') {
      const dataset = this.getActiveDataset();
      const optimizerKey = `${this.state.cityId}|${this.optimizerGoal}|${dataset.id}`;
      if (
        this.utilityDrawerEl.dataset.optimizerKey === optimizerKey &&
        this.utilityDrawerEl.querySelector('#optimizer-status-area')
      ) {
        this.updateOptimizerDrawerStatus();
        return;
      }
      this.utilityDrawerEl.dataset.optimizerKey = optimizerKey;

      this.utilityDrawerEl.innerHTML = `
        <div class="drawer-head">
          <div><h2 class="drawer-title">Find best plan</h2><div class="drawer-sub">${dataset.name} · best of the modeled options evaluated</div></div>
          <button type="button" id="ut-close" class="close-btn" aria-label="Close plan finder">×</button>
        </div>
        <label class="optimizer-field">Objective
          <select id="optimizer-goal">
            <option value="least_runoff" ${this.optimizerGoal === 'least_runoff' ? 'selected' : ''}>Least runoff under budget</option>
            <option value="most_reused" ${this.optimizerGoal === 'most_reused' ? 'selected' : ''}>Most water reused under budget</option>
            <option value="cost_target" ${this.optimizerGoal === 'cost_target' ? 'selected' : ''}>Lowest upfront cost to hit a runoff-reduction target</option>
          </select>
        </label>
        ${this.optimizerGoal === 'cost_target' ? `<label class="optimizer-field">How much less water should reach the drain?
          <span class="optimizer-input-unit"><input id="optimizer-target" type="number" min="0" step="1000" value="${cubicMetresToLitres(this.optimizerTargetM3)}" /><span>L less runoff reaching drain</span></span>
        </label>` : ''}
        <label class="optimizer-field">Upfront budget
          <span id="optimizer-budget-value" class="optimizer-budget-value">$${this.state.budgetUsd.toLocaleString()}</span>
          <input id="optimizer-budget" type="range" min="50000" max="220000" step="10000" value="${this.state.budgetUsd}" />
        </label>
        <button type="button" id="optimizer-run" class="btn btn--primary" ${this.optimizerLoading ? 'disabled' : ''}>${this.optimizerLoading ? 'Testing layouts…' : 'Run search'}</button>
        <div id="optimizer-status-area">${this.renderOptimizerStatusHtml()}</div>
      `;

      this.utilityDrawerEl.querySelector('#optimizer-goal')?.addEventListener('change', (event) => {
        this.optimizerGoal = (event.target as HTMLSelectElement).value as PlanSearchGoal;
        this.invalidateOptimizerSearch();
        this.updateUI();
      });
      this.utilityDrawerEl.querySelector('#optimizer-target')?.addEventListener('input', (event) => {
        this.optimizerTargetM3 = litresToCubicMetres(Math.max(0, Number((event.target as HTMLInputElement).value) || 0));
        this.invalidateOptimizerSearch();
        this.updateOptimizerDrawerStatus();
        this.renderMaps();
      });
      this.utilityDrawerEl.querySelector('#optimizer-budget')?.addEventListener('input', (event) => {
        this.invalidateOptimizerSearch();
        this.state.budgetUsd = Number((event.target as HTMLInputElement).value);
        const budgetValueEl = this.utilityDrawerEl.querySelector('#optimizer-budget-value');
        if (budgetValueEl) {
          budgetValueEl.textContent = `$${this.state.budgetUsd.toLocaleString()}`;
        }
        this.updateOptimizerDrawerStatus();
        this.renderMaps();
      });
      this.utilityDrawerEl.querySelector('#optimizer-run')?.addEventListener('click', () => this.startBestPlanSearch());
      this.bindOptimizerStatusEvents();
    } else {
      // Compare other plans (full leaderboard tucked behind button)
      const ds = RAINFALL_DATASETS[this.state.rainfallDatasetId];
      const planningDs = RAINFALL_DATASETS.planning_oct;
      const singleStormDs = { ...planningDs, steps: [planningDs.steps[0]] };
      const noRet: RetrofitPlan = { controls: { A: 'none', B: 'none', C: 'none', D: 'none' }, installRainGarden: false };
      const bigFirst = tankAssignmentToPlan(
        selectBiggestRoofsBaseline(
          ROOF_ORDER.map((id) => ({
            id,
            objectId: this.state.sites[id].objectId,
            areaM2: this.state.sites[id].areaM2,
            connectableShare: this.state.sites[id].connectableShare,
            available: this.state.sites[id].available,
          })),
        ) ?? BASELINE_LAYOUT,
      );
      const best1 = optimizeMixedRetrofit(this.state.sites, singleStormDs, this.state.budgetUsd, this.state.gardenAvailable).leastOutlet.plan;
      const bestPlan = optimizeMixedRetrofit(this.state.sites, planningDs, this.state.budgetUsd, this.state.gardenAvailable).leastOutlet.plan;
      const active = this.getCurrentActivePlans();

      const rows: Array<{ name: string; sim: SimulationSummary }> = [
        { name: 'No retrofit', sim: simulateNetwork(this.state.sites, noRet, ds, this.state.gardenAvailable) },
        { name: 'Biggest roofs', sim: simulateNetwork(this.state.sites, bigFirst, ds, this.state.gardenAvailable) },
        { name: 'Best 1-storm', sim: simulateNetwork(this.state.sites, best1, ds, this.state.gardenAvailable) },
        { name: 'Best planning', sim: simulateNetwork(this.state.sites, bestPlan, ds, this.state.gardenAvailable) },
        { name: this.state.planMode === 'mixed_budget' ? 'Proposed retrofit' : 'Your layout', sim: simulateNetwork(this.state.sites, active.rightPlan, ds, this.state.gardenAvailable) },
      ];
      const minOut = Math.min(...rows.map((r) => r.sim.totalOutletM3));

      this.utilityDrawerEl.innerHTML = `
        <div class="drawer-head">
          <div><h2 class="drawer-title">Compare other plans</h2><div class="drawer-sub">${ds.name}</div></div>
          <button type="button" id="ut-close" class="close-btn">×</button>
        </div>
        <table class="lb-table">
          <thead><tr><th>Plan</th><th>Runoff reduction</th><th>Water reused</th><th>Runoff reaching drain</th></tr></thead>
          <tbody>
            ${rows
              .map((r) => {
                const reduction = Math.max(0, rows[0].sim.totalOutletM3 - r.sim.totalOutletM3);
                const isBest = Math.abs(r.sim.totalOutletM3 - minOut) < 0.05;
                return `<tr class="${isBest ? 'lb-best' : ''}"><td>${r.name}</td><td>${formatLitres(reduction)} less runoff reaching drain</td><td>${formatLitres(r.sim.totalReusedM3)} reused</td><td>${formatLitres(r.sim.totalOutletM3)} runoff</td></tr>`;
              })
              .join('')}
          </tbody>
        </table>
      `;
    }

    this.utilityDrawerEl.querySelector('#ut-close')?.addEventListener('click', () => {
      this.state.utilityPanel = null;
      this.updateUI();
    });
  }

  private renderMaps(): void {
    const ds = this.getActiveDataset();
    const active = this.getCurrentActivePlans();
    const stepIdx = Math.min(this.state.stepIndex, ds.steps.length - 1);
    const currentStep = ds.steps[stepIdx];
    const isDrySpotlight = this.state.mode === 'compare' && currentStep.phase === 'dry';

    const leftSim = simulateNetwork(this.state.sites, active.leftPlan, ds, this.state.gardenAvailable);
    const rightSim = simulateNetwork(this.state.sites, active.rightPlan, ds, this.state.gardenAvailable);

    const availableByRoof: Record<RoofId, boolean> = {
      A: this.state.sites.A.available,
      B: this.state.sites.B.available,
      C: this.state.sites.C.available,
      D: this.state.sites.D.available,
    };

    const now = performance.now();
    const previousStep = ds.steps[stepIdx - 1];
    const rainIntensity = currentStep.phase.startsWith('storm')
      ? quickPhaseFade(this.state.stepProgress)
      : previousStep?.phase.startsWith('storm')
        ? quickPhaseFade(1 - this.state.stepProgress)
        : 0;
    const selectedRoofId = this.state.selection?.kind === 'roof' ? this.state.selection.roofId : null;
    const selectedRouteId = this.state.selection?.kind === 'route' ? this.state.selection.route.id : null;

    this.leftCanvas.render({
      stepResult: leftSim.steps[stepIdx],
      previousStepResult: leftSim.steps[stepIdx - 1],
      stepProgress: this.state.stepProgress,
      rainIntensity,
      reducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      showTerrain: this.state.showTerrain,
      plan: active.leftPlan,
      availableByRoof,
      camera: this.state.camera,
      dryGapSpotlight: isDrySpotlight,
      selectedOutletId: this.state.selectedOutletId,
      selectedRoofId,
      selectedRouteId,
      selectedPaved: this.state.selection?.kind === 'paved',
      selectedGarden: this.state.selection?.kind === 'garden',
      hoveredRoofId: this.state.hoveredRoofId,
      hoverTooltip: this.state.hoverTooltip?.canvasSide === 'left' ? this.state.hoverTooltip : null,
      dimNonContributing: this.state.mode === 'trace',
      showFillBars: this.state.mode === 'compare',
      showRoutes: this.state.mode === 'trace' || this.state.isPlaying || isDrySpotlight,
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
        previousStepResult: rightSim.steps[stepIdx - 1],
        stepProgress: this.state.stepProgress,
        rainIntensity,
        reducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
        showTerrain: this.state.showTerrain,
        plan: active.rightPlan,
        availableByRoof,
        camera: this.state.camera,
        dryGapSpotlight: isDrySpotlight,
        selectedOutletId: this.state.selectedOutletId,
        selectedRoofId,
        selectedRouteId,
        selectedPaved: this.state.selection?.kind === 'paved',
        selectedGarden: this.state.selection?.kind === 'garden',
        hoveredRoofId: this.state.hoveredRoofId,
        hoverTooltip: this.state.hoverTooltip?.canvasSide === 'right' ? this.state.hoverTooltip : null,
        dimNonContributing: false,
        showFillBars: true,
        showRoutes: this.state.isPlaying || isDrySpotlight,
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
