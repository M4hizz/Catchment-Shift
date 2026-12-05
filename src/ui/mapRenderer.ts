import type {
  FootprintGeometryDataset,
  Point2D,
  ProjectedFootprint,
  Ring2D,
} from '../data/geometryLoader';
import type { RoofId } from '../data/scenario';
import {
  type TankAssignment,
  type TankRole,
} from '../model/catchment';
import {
  type DrainagePointId,
  type EvidenceType,
  type RetrofitPlan,
  type RouteFlowRecord,
  type SimulationStepResult,
} from '../model/network';

export interface TankMoveTransition {
  readonly from: TankAssignment;
  readonly to: TankAssignment;
  readonly progress: number;
}

export interface DragState {
  readonly role: TankRole;
  readonly sourceRoofId: RoofId;
  readonly pointerX: number;
  readonly pointerY: number;
  readonly isDragging: boolean;
  readonly hoverTargetRoofId: RoofId | null;
  readonly previewText: string | null;
}

export interface ArmedMoveState {
  readonly role: TankRole;
  readonly sourceRoofId: RoofId;
  readonly hoverTargetRoofId: RoofId | null;
  readonly previewText: string | null;
}

export type MapClickHit =
  | { readonly kind: 'tank'; readonly role: TankRole; readonly roofId: RoofId }
  | { readonly kind: 'roof'; readonly roofId: RoofId }
  | { readonly kind: 'paved' }
  | { readonly kind: 'garden' }
  | { readonly kind: 'outlet'; readonly outletId: DrainagePointId }
  | { readonly kind: 'route'; readonly route: RouteFlowRecord }
  | null;

export interface DrainageMapRenderState {
  readonly stepResult: SimulationStepResult;
  readonly plan: RetrofitPlan;
  readonly availableByRoof: Record<RoofId, boolean>;
  readonly selectedOutletId: DrainagePointId | null;
  readonly selectedRoofId: RoofId | null;
  readonly selectedRouteId: string | null;
  readonly selectedPaved: boolean;
  readonly selectedGarden: boolean;
  readonly hoveredRoofId: RoofId | null;
  readonly hoverTooltip?: { readonly x: number; readonly y: number; readonly text: string } | null;
  readonly dimNonContributing: boolean;
  readonly showFillBars: boolean;
  readonly showRoutes: boolean;
  readonly draggableTanksAssignment: TankAssignment | null;
  readonly dragState: DragState | null;
  readonly armedMove: ArmedMoveState | null;
  readonly tankMoveTransition: TankMoveTransition | null;
  readonly animClockMs: number;
  readonly maxRouteVolumeM3: number;
}

interface ViewportTransform {
  readonly scale: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly width: number;
  readonly height: number;
}

interface TankTrayRect {
  readonly role: TankRole;
  readonly roofId: RoofId;
  readonly cx: number;
  readonly cy: number;
  readonly w: number;
  readonly h: number;
}

const PITCH_Y = 0.78;
const HEIGHT_PX_SCALE = 0.75;
const ROOF_ORDER: readonly RoofId[] = ['A', 'B', 'C', 'D'];

function easeOutCubic(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - clamped, 3);
}

function pointInRing(px: number, py: number, ring: readonly Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const intersects =
      yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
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

function computeViewport(
  dataset: FootprintGeometryDataset,
  width: number,
  height: number,
): ViewportTransform {
  const padLeft = 64;
  const padRight = 64;
  const padTop = 58;
  const padBottom = 64;

  const usableW = Math.max(160, width - padLeft - padRight);
  const usableH = Math.max(160, height - padTop - padBottom);

  const { minX, maxX, minY, maxY } = dataset.boundsMeters;
  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, (maxY - minY) * PITCH_Y);

  const scale = Math.min(usableW / spanX, usableH / spanY);
  const drawnW = spanX * scale;
  const drawnH = spanY * scale;

  const offsetX = padLeft + (usableW - drawnW) / 2 - minX * scale;
  const offsetY = padTop + (usableH - drawnH) / 2 + maxY * PITCH_Y * scale;

  return { scale, offsetX, offsetY, width, height };
}

function toGroundPoint(pt: Point2D, vp: ViewportTransform): Point2D {
  return [vp.offsetX + pt[0] * vp.scale, vp.offsetY - pt[1] * PITCH_Y * vp.scale];
}

function toRoofPoint(pt: Point2D, heightM: number, vp: ViewportTransform): Point2D {
  const [gx, gy] = toGroundPoint(pt, vp);
  return [gx, gy - heightM * vp.scale * HEIGHT_PX_SCALE];
}

export class DrainageNeighborhoodCanvas {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly dataset: FootprintGeometryDataset;
  private cssWidth = 900;
  private cssHeight = 520;
  private lastRoutesRendered: Array<{ route: RouteFlowRecord; p0: Point2D; p1: Point2D }> = [];

  constructor(canvas: HTMLCanvasElement, dataset: FootprintGeometryDataset) {
    const context = canvas.getContext('2d');
    if (!context) throw new Error('2D context unavailable');
    this.canvas = canvas;
    this.ctx = context;
    this.dataset = dataset;
  }

  public resize(width: number, height: number): void {
    if (width <= 0 || height <= 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.cssWidth = width;
    this.cssHeight = height;
    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  private getNodeScreenPoint(nodeId: string, vp: ViewportTransform): Point2D {
    const bd = this.dataset.blockDrainage;
    if (nodeId === 'CB-61879') return toGroundPoint(bd.southBasinCenterMeters, vp);
    if (nodeId === 'OUTLET-NE') return toGroundPoint(bd.northOutletCenterMeters, vp);
    if (nodeId === 'G1') return toGroundPoint(bd.gardenZoneCenterMeters, vp);
    if (nodeId === 'P1') return toGroundPoint(bd.pavedLotCenterMeters, vp);
    if (nodeId.startsWith('cistern-')) {
      const rId = nodeId.replace('cistern-', '') as RoofId;
      const fp = this.dataset.footprints[rId];
      const [rx, ry] = toRoofPoint(fp.centroidMeters, fp.schematicHeightM, vp);
      return [rx, ry - 22];
    }
    const rId = nodeId as RoofId;
    const fp = this.dataset.footprints[rId];
    return toRoofPoint(fp.centroidMeters, fp.schematicHeightM, vp);
  }

  private getTankTrayRect(roofId: RoofId, role: TankRole, vp: ViewportTransform): TankTrayRect {
    const fp = this.dataset.footprints[roofId];
    const [rx, ry] = toRoofPoint(fp.centroidMeters, fp.schematicHeightM, vp);
    return {
      role,
      roofId,
      cx: rx,
      cy: ry - 26,
      w: role === 'primary' ? 50 : 38,
      h: 36,
    };
  }

  public hitTest(
    clientX: number,
    clientY: number,
    draggableAssignment: TankAssignment | null,
  ): MapClickHit {
    const rect = this.canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const vp = computeViewport(this.dataset, this.cssWidth, this.cssHeight);
    const bd = this.dataset.blockDrainage;

    // 1. Draggable tank trays (when in 3-tank drag mode)
    if (draggableAssignment) {
      const trays: TankTrayRect[] = [
        this.getTankTrayRect(draggableAssignment.primary, 'primary', vp),
        this.getTankTrayRect(draggableAssignment.secondary, 'secondary', vp),
      ];
      for (const tray of trays) {
        if (
          x >= tray.cx - tray.w / 2 - 4 &&
          x <= tray.cx + tray.w / 2 + 4 &&
          y >= tray.cy - tray.h / 2 - 4 &&
          y <= tray.cy + tray.h / 2 + 4
        ) {
          return { kind: 'tank', role: tray.role, roofId: tray.roofId };
        }
      }
    }

    // 2. Clickable drainage points (CB-61879, OUTLET-NE)
    const southPt = toGroundPoint(bd.southBasinCenterMeters, vp);
    if (Math.hypot(x - southPt[0], y - southPt[1]) <= 18) {
      return { kind: 'outlet', outletId: 'CB-61879' };
    }
    const northPt = toGroundPoint(bd.northOutletCenterMeters, vp);
    if (Math.hypot(x - northPt[0], y - northPt[1]) <= 18) {
      return { kind: 'outlet', outletId: 'OUTLET-NE' };
    }

    // 3. Rain garden G1
    const gardenRing = bd.gardenZoneRingMeters.map((pt) => toGroundPoint(pt, vp));
    const gardenCenter = toGroundPoint(bd.gardenZoneCenterMeters, vp);
    if (pointInRing(x, y, gardenRing) || Math.hypot(x - gardenCenter[0], y - gardenCenter[1]) <= 16) {
      return { kind: 'garden' };
    }

    // 4. Candidate roofs (south-to-north priority)
    const sortedRoofs = [...ROOF_ORDER].sort(
      (a, b) =>
        this.dataset.footprints[a].centroidMeters[1] -
        this.dataset.footprints[b].centroidMeters[1],
    );
    for (const roofId of sortedRoofs) {
      const fp = this.dataset.footprints[roofId];
      for (const ring of fp.ringsMeters) {
        const roofRing = ring.map((pt) => toRoofPoint(pt, fp.schematicHeightM, vp));
        if (pointInRing(x, y, roofRing)) {
          return { kind: 'roof', roofId };
        }
      }
      const [rx, ry] = toRoofPoint(fp.centroidMeters, fp.schematicHeightM, vp);
      if (Math.hypot(x - rx, y - ry) <= 18) {
        return { kind: 'roof', roofId };
      }
    }

    // 5. Paved lot P1
    const pavedRing = bd.pavedLotRingMeters.map((pt) => toGroundPoint(pt, vp));
    if (pointInRing(x, y, pavedRing)) {
      return { kind: 'paved' };
    }

    // 6. Flow routes
    for (const item of this.lastRoutesRendered) {
      if (distToSegment(x, y, item.p0[0], item.p0[1], item.p1[0], item.p1[1]) <= 8) {
        return { kind: 'route', route: item.route };
      }
    }

    return null;
  }

  public render(state: DrainageMapRenderState): void {
    const { ctx } = this;
    const w = this.cssWidth;
    const h = this.cssHeight;
    const vp = computeViewport(this.dataset, w, h);

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#ece8de';
    ctx.fillRect(0, 0, w, h);

    this.drawContours(vp);
    this.drawStreets(vp);
    this.drawContextBuildings(vp, state);
    this.drawStreetLabels(vp);
    this.drawPavedAndGarden(vp, state);
    this.drawCandidateBuildings(vp, state);
    this.drawRoutes(vp, state);
    this.drawDrainagePoints(vp, state);
    this.drawRoofBadgesAndFillBars(vp, state);
    if (state.draggableTanksAssignment) {
      this.drawDraggableTrays(vp, state);
    }
    this.drawDropPreview(vp, state);
    this.drawHoverTooltip(state);
    this.drawMapFurniture(vp);
  }

  private drawContours(vp: ViewportTransform): void {
    const { ctx } = this;
    const contours = this.dataset.contextContours ?? [];
    if (contours.length === 0) return;

    ctx.save();
    ctx.strokeStyle = 'rgba(138, 128, 110, 0.24)';
    ctx.lineWidth = 0.85;
    for (const c of contours) {
      for (const path of c.pathsMeters) {
        ctx.beginPath();
        path.forEach((pt, idx) => {
          const [gx, gy] = toGroundPoint(pt, vp);
          if (idx === 0) ctx.moveTo(gx, gy);
          else ctx.lineTo(gx, gy);
        });
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  private drawStreets(vp: ViewportTransform): void {
    const { ctx } = this;
    const streets = this.dataset.contextStreets ?? [];
    if (streets.length === 0) return;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    ctx.strokeStyle = '#dad4c6';
    ctx.lineWidth = Math.max(5, 10 * vp.scale);
    for (const s of streets) {
      for (const p of s.pathsMeters) {
        ctx.beginPath();
        p.forEach((pt, i) => {
          const [gx, gy] = toGroundPoint(pt, vp);
          if (i === 0) ctx.moveTo(gx, gy);
          else ctx.lineTo(gx, gy);
        });
        ctx.stroke();
      }
    }

    ctx.strokeStyle = '#f8f6f0';
    ctx.lineWidth = Math.max(3.5, 6.8 * vp.scale);
    for (const s of streets) {
      for (const p of s.pathsMeters) {
        ctx.beginPath();
        p.forEach((pt, i) => {
          const [gx, gy] = toGroundPoint(pt, vp);
          if (i === 0) ctx.moveTo(gx, gy);
          else ctx.lineTo(gx, gy);
        });
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  private drawStreetLabels(vp: ViewportTransform): void {
    const { ctx } = this;
    const streets = this.dataset.contextStreets ?? [];
    if (streets.length === 0) return;

    ctx.save();
    const labeled = new Set<string>();
    const boxes: Array<{ x: number; y: number; w: number; h: number }> = [];

    for (const street of streets) {
      const name = street.name;
      if (
        !name ||
        name === 'PRIVATE RD' ||
        name === 'PROPOSED COLLECTOR' ||
        name === 'AIRPORT RD' ||
        name.includes('DRIVEWAY') ||
        labeled.has(name)
      ) {
        continue;
      }
      const path = street.pathsMeters[0];
      if (!path || path.length < 2) continue;

      let best: { mx: number; my: number; angle: number; len: number } | null = null;
      for (let i = 0; i < path.length - 1; i++) {
        const [x0, y0] = toGroundPoint(path[i], vp);
        const [x1, y1] = toGroundPoint(path[i + 1], vp);
        const mx = (x0 + x1) / 2;
        const my = (y0 + y1) / 2;
        if (mx < 70 || mx > vp.width - 70 || my < 40 || my > vp.height - 40) continue;
        const len = Math.hypot(x1 - x0, y1 - y0);
        if (!best || len > best.len) {
          let angle = Math.atan2(y1 - y0, x1 - x0);
          if (angle > Math.PI / 2) angle -= Math.PI;
          if (angle < -Math.PI / 2) angle += Math.PI;
          best = { mx, my, angle, len };
        }
      }

      if (!best || best.len < 36) continue;
      ctx.font = '700 9.5px system-ui, -apple-system, sans-serif';
      const lw = ctx.measureText(name).width + 10;
      const box = { x: best.mx - lw / 2, y: best.my - 8, w: lw, h: 16 };
      if (boxes.some((b) => box.x < b.x + b.w && box.x + box.w > b.x && box.y < b.y + b.h && box.y + box.h > b.y)) {
        continue;
      }

      labeled.add(name);
      boxes.push(box);
      ctx.save();
      ctx.translate(best.mx, best.my);
      ctx.rotate(best.angle);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.strokeStyle = 'rgba(248, 246, 240, 0.85)';
      ctx.lineWidth = 3;
      ctx.strokeText(name, 0, 0);
      ctx.fillStyle = 'rgba(95, 91, 82, 0.62)';
      ctx.fillText(name, 0, 0);
      ctx.restore();
    }
    ctx.restore();
  }

  private drawContextBuildings(vp: ViewportTransform, state: DrainageMapRenderState): void {
    const { ctx } = this;
    const buildings = this.dataset.contextBuildings ?? [];
    ctx.save();
    if (state.dimNonContributing) ctx.globalAlpha = 0.45;
    for (const b of buildings) {
      const ring = b.ringsMeters[0];
      if (!ring || ring.length < 3) continue;
      const [gx0, gy0] = toGroundPoint(ring[0], vp);
      if (gx0 < -140 || gx0 > vp.width + 140 || gy0 < -140 || gy0 > vp.height + 140) continue;
      this.drawExtrudedMass(ring, b.schematicHeightM, vp, '#e1dcd0', '#cec8ba', '#c4bdb0', false);
    }
    ctx.restore();
  }

  private drawExtrudedMass(
    ring: Ring2D,
    heightM: number,
    vp: ViewportTransform,
    roofFill: string,
    wallFill: string,
    strokeColor: string,
    withShadow: boolean,
  ): void {
    const { ctx } = this;
    const groundPts = ring.map((pt) => toGroundPoint(pt, vp));
    const roofPts = ring.map((pt) => toRoofPoint(pt, heightM, vp));

    if (withShadow) {
      ctx.save();
      ctx.beginPath();
      groundPts.forEach(([x, y], idx) => {
        if (idx === 0) ctx.moveTo(x + 3.5, y + 3.5);
        else ctx.lineTo(x + 3.5, y + 3.5);
      });
      ctx.closePath();
      ctx.fillStyle = 'rgba(31, 36, 43, 0.14)';
      ctx.fill();
      ctx.restore();
    }

    ctx.save();
    ctx.fillStyle = wallFill;
    for (let i = 0; i < groundPts.length - 1; i++) {
      ctx.beginPath();
      ctx.moveTo(groundPts[i][0], groundPts[i][1]);
      ctx.lineTo(groundPts[i + 1][0], groundPts[i + 1][1]);
      ctx.lineTo(roofPts[i + 1][0], roofPts[i + 1][1]);
      ctx.lineTo(roofPts[i][0], roofPts[i][1]);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    roofPts.forEach(([x, y], idx) => {
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.closePath();
    ctx.fillStyle = roofFill;
    ctx.fill();
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = 1;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.restore();
  }

  private drawPavedAndGarden(vp: ViewportTransform, state: DrainageMapRenderState): void {
    const { ctx } = this;
    const bd = this.dataset.blockDrainage;

    // Paved courtyard P1
    const pavedPts = bd.pavedLotRingMeters.map((pt) => toGroundPoint(pt, vp));
    ctx.save();
    ctx.beginPath();
    pavedPts.forEach(([x, y], idx) => (idx === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.closePath();
    ctx.fillStyle = state.selectedPaved ? '#cbd5e1' : '#d6d1c6';
    ctx.fill();
    ctx.strokeStyle = state.selectedPaved ? '#111827' : '#8c8577';
    ctx.lineWidth = state.selectedPaved ? 2.2 : 1.2;
    ctx.setLineDash([4, 3]);
    ctx.stroke();
    ctx.restore();

    const [px, py] = toGroundPoint(bd.pavedLotCenterMeters, vp);
    ctx.save();
    ctx.font = '700 9.5px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#4b5563';
    ctx.fillText('P1 Lot', px, py);
    ctx.restore();

    // Rain Garden G1
    const gardenPts = bd.gardenZoneRingMeters.map((pt) => toGroundPoint(pt, vp));
    const gardenInstalled = state.stepResult.garden.installed;
    ctx.save();
    ctx.beginPath();
    gardenPts.forEach(([x, y], idx) => (idx === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.closePath();

    if (gardenInstalled) {
      ctx.fillStyle = '#bbf7d0';
      ctx.fill();
      ctx.strokeStyle = state.selectedGarden ? '#111827' : '#15803d';
      ctx.lineWidth = state.selectedGarden ? 2.5 : 1.8;
      ctx.stroke();
    } else {
      ctx.fillStyle = 'rgba(220, 252, 231, 0.38)';
      ctx.fill();
      ctx.strokeStyle = state.selectedGarden ? '#111827' : '#16a34a';
      ctx.lineWidth = 1.4;
      ctx.setLineDash([4, 3]);
      ctx.stroke();
    }
    ctx.restore();

    const [gx, gy] = toGroundPoint(bd.gardenZoneCenterMeters, vp);
    ctx.save();
    const gLabel = gardenInstalled ? 'G1 Garden' : 'G1';
    ctx.font = '700 9.5px system-ui, -apple-system, sans-serif';
    const gw = ctx.measureText(gLabel).width + 10;
    drawRoundedRect(ctx, gx - gw / 2, gy + 10, gw, 15, 3);
    ctx.fillStyle = gardenInstalled ? '#166534' : 'rgba(255,255,255,0.94)';
    ctx.fill();
    ctx.strokeStyle = '#16a34a';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = gardenInstalled ? '#ffffff' : '#166534';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(gLabel, gx, gy + 18.5);

    if (gardenInstalled && state.showFillBars) {
      const cap = Math.max(1, state.stepResult.garden.capacityM3);
      const fill = Math.min(1, state.stepResult.garden.endStoredM3 / cap);
      this.drawMiniFillBar(gx, gy - 12, fill, '#15803d', state.stepResult.garden.overflowNowM3 > 0.05);
    }
    ctx.restore();
  }

  private drawCandidateBuildings(vp: ViewportTransform, state: DrainageMapRenderState): void {
    const { ctx } = this;
    const ordered = [...ROOF_ORDER].sort(
      (a, b) =>
        this.dataset.footprints[b].centroidMeters[1] -
        this.dataset.footprints[a].centroidMeters[1],
    );

    const activeSourceRoof =
      state.dragState?.isDragging
        ? state.dragState.sourceRoofId
        : state.armedMove?.sourceRoofId ?? null;
    const hoverTargetRoof =
      state.dragState?.hoverTargetRoofId ?? state.armedMove?.hoverTargetRoofId ?? null;

    for (const roofId of ordered) {
      const fp: ProjectedFootprint = this.dataset.footprints[roofId];
      const snap = state.stepResult.sites[roofId];
      const isAvailable = state.availableByRoof[roofId];
      const isSelected = state.selectedRoofId === roofId;
      const isHovered = state.hoveredRoofId === roofId;
      const ctrlId = state.plan.controls[roofId];
      const hasControl = isAvailable && ctrlId !== 'none';

      // When CB-61879 is selected in Trace mode, Roof A does not contribute to CB-61879 -> dim it
      const isContributing =
        !state.dimNonContributing ||
        state.selectedOutletId !== 'CB-61879' ||
        roofId !== 'A';

      const isValidDrop =
        activeSourceRoof !== null && isAvailable && roofId !== activeSourceRoof;
      const isDropHover = isValidDrop && hoverTargetRoof === roofId;

      let roofFill = '#ddd7ca';
      if (!isAvailable) {
        roofFill = '#e5e0d4';
      } else if (hasControl) {
        roofFill = '#d4e2f4';
      } else if (snap.bypassM3 > 0.05) {
        roofFill = '#ebd8bd';
      }

      const wallFill = hasControl ? '#93a6be' : '#b7ae9d';

      ctx.save();
      if (!isContributing) ctx.globalAlpha = 0.32;

      for (const ring of fp.ringsMeters) {
        this.drawExtrudedMass(
          ring,
          fp.schematicHeightM,
          vp,
          roofFill,
          wallFill,
          '#4b5563',
          true,
        );

        const roofPts = ring.map((pt) => toRoofPoint(pt, fp.schematicHeightM, vp));
        if (!isAvailable) {
          ctx.save();
          ctx.beginPath();
          roofPts.forEach(([x, y], idx) => (idx === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
          ctx.closePath();
          ctx.clip();
          ctx.strokeStyle = 'rgba(107, 114, 128, 0.45)';
          ctx.lineWidth = 1.2;
          const b = fp.boundsMeters;
          const [minX, maxY] = toRoofPoint([b.minX, b.maxY], fp.schematicHeightM, vp);
          const [maxX, minY] = toRoofPoint([b.maxX, b.minY], fp.schematicHeightM, vp);
          const span = maxX - minX + (minY - maxY);
          for (let off = -span; off <= span; off += 9) {
            ctx.beginPath();
            ctx.moveTo(minX + off, maxY);
            ctx.lineTo(minX + off - (minY - maxY), minY);
            ctx.stroke();
          }
          ctx.restore();
        }

        ctx.save();
        ctx.beginPath();
        roofPts.forEach(([x, y], idx) => (idx === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
        ctx.closePath();
        ctx.lineJoin = 'round';
        if (isDropHover) {
          ctx.strokeStyle = '#1d4ed8';
          ctx.lineWidth = 3.2;
        } else if (isValidDrop) {
          ctx.strokeStyle = '#2563eb';
          ctx.lineWidth = 2.2;
          ctx.setLineDash([5, 4]);
        } else if (isSelected) {
          ctx.strokeStyle = '#111827';
          ctx.lineWidth = 2.8;
        } else if (isHovered) {
          ctx.strokeStyle = '#1f2937';
          ctx.lineWidth = 2;
        } else if (!isAvailable) {
          ctx.strokeStyle = '#9ca3af';
          ctx.lineWidth = 1.4;
          ctx.setLineDash([4, 4]);
        } else {
          ctx.strokeStyle = '#374151';
          ctx.lineWidth = 1.5;
        }
        ctx.stroke();
        ctx.restore();
      }
      ctx.restore();
    }
  }

  private drawRoutes(vp: ViewportTransform, state: DrainageMapRenderState): void {
    this.lastRoutesRendered = [];
    if (!state.showRoutes) return;

    const { ctx } = this;
    const pulse = (state.animClockMs * 0.035) % 18;

    for (const route of state.stepResult.routes) {
      if (state.dimNonContributing && state.selectedOutletId === 'CB-61879') {
        if (route.fromNodeId === 'A' || route.toNodeId === 'OUTLET-NE') {
          continue;
        }
      }

      const p0 = this.getNodeScreenPoint(route.fromNodeId, vp);
      const p1 = this.getNodeScreenPoint(route.toNodeId, vp);
      this.lastRoutesRendered.push({ route, p0, p1 });

      const isSelected = state.selectedRouteId === route.id;
      const volRatio = Math.min(1, route.volumeM3 / Math.max(10, state.maxRouteVolumeM3));
      const lineWidth = (isSelected ? 2 : 0) + (route.volumeM3 > 0.05 ? 1.8 + volRatio * 4.2 : 1.1);

      let strokeColor = '#1d4ed8';
      if (route.kind === 'bypass') strokeColor = '#d97706';
      else if (route.kind === 'overflow') strokeColor = '#92400e';
      else if (route.kind === 'terrain_surface') strokeColor = '#475569';

      const dashPattern = this.getDashForEvidence(route.evidenceType);

      ctx.save();
      ctx.strokeStyle = isSelected ? '#111827' : strokeColor;
      ctx.lineWidth = lineWidth;
      ctx.setLineDash(dashPattern);
      if (route.volumeM3 > 0.05 && dashPattern.length > 0) {
        ctx.lineDashOffset = -pulse;
      }
      ctx.beginPath();
      ctx.moveTo(p0[0], p0[1]);
      ctx.lineTo(p1[0], p1[1]);
      ctx.stroke();

      // Direction arrow near destination
      const dx = p1[0] - p0[0];
      const dy = p1[1] - p0[1];
      const len = Math.hypot(dx, dy);
      if (len > 18) {
        const angle = Math.atan2(dy, dx);
        const ax = p0[0] + dx * 0.65;
        const ay = p0[1] + dy * 0.65;
        ctx.setLineDash([]);
        ctx.fillStyle = isSelected ? '#111827' : strokeColor;
        ctx.translate(ax, ay);
        ctx.rotate(angle);
        ctx.beginPath();
        ctx.moveTo(5, 0);
        ctx.lineTo(-4, -3.8);
        ctx.lineTo(-4, 3.8);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    }
  }

  private getDashForEvidence(ev: EvidenceType): number[] {
    if (ev === 'mapped_asset') return [];
    if (ev === 'terrain_inferred') return [8, 5];
    return [3, 4];
  }

  private drawDrainagePoints(vp: ViewportTransform, state: DrainageMapRenderState): void {
    const { ctx } = this;
    const bd = this.dataset.blockDrainage;

    const points: Array<{
      id: DrainagePointId;
      pos: Point2D;
      title: string;
      elev: number;
      vol: number;
      isMapped: boolean;
    }> = [
      {
        id: 'CB-61879',
        pos: toGroundPoint(bd.southBasinCenterMeters, vp),
        title: 'Drain',
        elev: bd.southBasinElevM,
        vol: state.stepResult.southBasinVolumeM3,
        isMapped: true,
      },
      {
        id: 'OUTLET-NE',
        pos: toGroundPoint(bd.northOutletCenterMeters, vp),
        title: 'Outlet',
        elev: bd.northOutletElevM,
        vol: state.stepResult.northOutletVolumeM3,
        isMapped: false,
      },
    ];

    for (const pt of points) {
      const selected = state.selectedOutletId === pt.id;
      const [x, y] = pt.pos;

      ctx.save();
      ctx.beginPath();
      ctx.arc(x, y, selected ? 10 : 8, 0, Math.PI * 2);
      ctx.fillStyle = selected ? '#1d4ed8' : '#ffffff';
      ctx.fill();
      ctx.lineWidth = selected ? 2.5 : 1.8;
      ctx.strokeStyle = pt.isMapped ? '#0f172a' : '#475569';
      if (!pt.isMapped) ctx.setLineDash([3, 2]);
      ctx.stroke();
      ctx.setLineDash([]);

      // Inner catch basin grate square
      ctx.fillStyle = selected ? '#ffffff' : '#334155';
      ctx.fillRect(x - 3, y - 3, 6, 6);

      // Persistent volume tag beside drainage point (CB-61879 sits below its grate so D stays clear)
      const label = `${pt.title} · ${pt.vol.toFixed(1)} m³`;
      ctx.font = '700 10.5px system-ui, -apple-system, sans-serif';
      const lw = ctx.measureText(label).width + 12;
      const lx =
        pt.id === 'CB-61879'
          ? Math.max(8, Math.min(vp.width - lw - 8, x - lw / 2))
          : Math.max(8, Math.min(vp.width - lw - 8, x + 13));
      const ly = pt.id === 'CB-61879' ? y + 13 : y - 10;
      drawRoundedRect(ctx, lx, ly, lw, 20, 4);
      ctx.fillStyle = selected ? '#1e3a8a' : 'rgba(255,255,255,0.95)';
      ctx.fill();
      ctx.strokeStyle = selected ? '#1e3a8a' : '#64748b';
      ctx.lineWidth = 1.2;
      ctx.stroke();

      ctx.fillStyle = selected ? '#ffffff' : '#1f242b';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, lx + 6, ly + 10.5);
      ctx.restore();
    }
  }

  private drawRoofBadgesAndFillBars(vp: ViewportTransform, state: DrainageMapRenderState): void {
    const { ctx } = this;

    for (const roofId of ROOF_ORDER) {
      const fp = this.dataset.footprints[roofId];
      const snap = state.stepResult.sites[roofId];
      const isAvailable = state.availableByRoof[roofId];
      const isSelected = state.selectedRoofId === roofId;
      const [rx, ry] = toRoofPoint(fp.centroidMeters, fp.schematicHeightM, vp);

      const isDimmed =
        state.dimNonContributing && state.selectedOutletId === 'CB-61879' && roofId === 'A';

      ctx.save();
      if (isDimmed) ctx.globalAlpha = 0.35;

      // Roof circle
      ctx.beginPath();
      ctx.arc(rx, ry, 12.5, 0, Math.PI * 2);
      ctx.fillStyle = !isAvailable ? '#f3f4f6' : isSelected ? '#111827' : '#ffffff';
      ctx.fill();
      ctx.lineWidth = isSelected ? 2 : 1.4;
      ctx.strokeStyle = !isAvailable ? '#9ca3af' : '#1f242b';
      ctx.stroke();

      ctx.fillStyle = !isAvailable ? '#6b7280' : isSelected ? '#ffffff' : '#111827';
      ctx.font = '800 12.5px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(roofId, rx, ry + 0.5);

      // Show subtle Excluded tag only when unavailable; schematic heights live in hover & inspector
      if (!isAvailable) {
        const tag = 'Excluded';
        ctx.font = '600 9px system-ui, -apple-system, sans-serif';
        const tw = ctx.measureText(tag).width + 8;
        drawRoundedRect(ctx, rx - tw / 2, ry + 15, tw, 13, 3);
        ctx.fillStyle = 'rgba(255,255,255,0.92)';
        ctx.fill();
        ctx.strokeStyle = '#9ca3af';
        ctx.lineWidth = 0.8;
        ctx.stroke();
        ctx.fillStyle = '#4b5563';
        ctx.fillText(tag, rx, ry + 22);
      }

      // Compact fill bar on roof when control is installed (details appear on hover/click)
      const ctrlId = state.plan.controls[roofId];
      if (state.showFillBars && isAvailable && ctrlId !== 'none' && !state.draggableTanksAssignment) {
        const cap = Math.max(1, snap.capacityM3);
        const fill = Math.min(1, snap.endStoredM3 / cap);
        this.drawMiniFillBar(
          rx,
          ry - 20,
          fill,
          '#1d4ed8',
          snap.overflowNowM3 > 0.05,
        );
      }

      ctx.restore();
    }
  }

  private drawMiniFillBar(
    cx: number,
    cy: number,
    fillRatio: number,
    color: string,
    isOverflowing: boolean,
    caption?: string,
  ): void {
    const { ctx } = this;
    const w = 44;
    const h = 8;
    ctx.save();
    drawRoundedRect(ctx, cx - w / 2, cy - h / 2, w, h, 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.fillStyle = color;
    ctx.fillRect(cx - w / 2 + 1, cy - h / 2 + 1, Math.max(0, (w - 2) * fillRatio), h - 2);
    ctx.strokeStyle = isOverflowing ? '#d97706' : '#334155';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    if (caption) {
      ctx.font = '700 9.5px system-ui, -apple-system, sans-serif';
      const tw = ctx.measureText(caption).width + 8;
      drawRoundedRect(ctx, cx - tw / 2, cy - 19, tw, 13, 3);
      ctx.fillStyle = 'rgba(255,255,255,0.95)';
      ctx.fill();
      ctx.strokeStyle = isOverflowing ? '#d97706' : '#94a3b8';
      ctx.lineWidth = 0.9;
      ctx.stroke();
      ctx.fillStyle = isOverflowing ? '#92400e' : '#1e3a8a';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(caption, cx, cy - 12.5);
    }
    ctx.restore();
  }

  private drawDraggableTrays(vp: ViewportTransform, state: DrainageMapRenderState): void {
    const assignment = state.draggableTanksAssignment;
    if (!assignment) return;

    if (state.tankMoveTransition && state.tankMoveTransition.progress < 1) {
      const t = easeOutCubic(state.tankMoveTransition.progress);
      for (const role of ['primary', 'secondary'] as const) {
        const rFrom = this.getTankTrayRect(
          role === 'primary' ? state.tankMoveTransition.from.primary : state.tankMoveTransition.from.secondary,
          role,
          vp,
        );
        const rTo = this.getTankTrayRect(
          role === 'primary' ? state.tankMoveTransition.to.primary : state.tankMoveTransition.to.secondary,
          role,
          vp,
        );
        const lift = Math.sin(Math.PI * t) * 18;
        const toRoof = role === 'primary' ? state.tankMoveTransition.to.primary : state.tankMoveTransition.to.secondary;
        const snap = state.stepResult.sites[toRoof];
        const fill = snap.capacityM3 > 0 ? snap.endStoredM3 / snap.capacityM3 : 0;
        this.drawTray(rFrom.cx + (rTo.cx - rFrom.cx) * t, rFrom.cy + (rTo.cy - rFrom.cy) * t - lift, role, fill, snap.overflowNowM3 > 0.05, true);
      }
      return;
    }

    for (const role of ['primary', 'secondary'] as const) {
      const roofId = role === 'primary' ? assignment.primary : assignment.secondary;
      const tray = this.getTankTrayRect(roofId, role, vp);
      const snap = state.stepResult.sites[roofId];
      const fill = snap.capacityM3 > 0 ? snap.endStoredM3 / snap.capacityM3 : 0;
      const isOverflowing = snap.overflowNowM3 > 0.05;
      const isDragged = state.dragState?.isDragging && state.dragState.role === role;
      const isArmed = state.armedMove?.role === role;

      if (isDragged && state.dragState) {
        this.drawTray(tray.cx, tray.cy, role, fill, isOverflowing, false, true);
        this.drawTray(state.dragState.pointerX, state.dragState.pointerY, role, fill, isOverflowing, true);
      } else {
        this.drawTray(tray.cx, tray.cy, role, fill, isOverflowing, isArmed);
      }
    }
  }

  private drawTray(
    cx: number,
    cy: number,
    role: TankRole,
    fillRatio: number,
    isOverflowing: boolean,
    highlighted: boolean,
    ghost = false,
  ): void {
    const { ctx } = this;
    const count = role === 'primary' ? 2 : 1;
    const w = count === 2 ? 50 : 38;
    const h = 36;
    const x = cx - w / 2;
    const y = cy - h / 2;

    ctx.save();
    if (ghost) ctx.globalAlpha = 0.35;
    drawRoundedRect(ctx, x, y, w, h, 5);
    ctx.fillStyle = highlighted ? '#eff6ff' : '#ffffff';
    ctx.fill();
    ctx.strokeStyle = highlighted ? '#1d4ed8' : isOverflowing ? '#d97706' : '#334155';
    ctx.lineWidth = highlighted ? 2 : 1.3;
    ctx.stroke();

    const vw = 12;
    const vh = 17;
    const spacing = 16;
    const sx = count === 2 ? cx - spacing / 2 : cx;
    const vy = cy - 4 - vh / 2;

    for (let i = 0; i < count; i++) {
      const vx = sx + i * spacing - vw / 2;
      drawRoundedRect(ctx, vx, vy, vw, vh, 2);
      ctx.fillStyle = '#f3f4f6';
      ctx.fill();
      if (fillRatio > 0) {
        ctx.fillStyle = '#1d4ed8';
        const fh = (vh - 2) * Math.min(1, fillRatio);
        ctx.fillRect(vx + 1, vy + 1 + (vh - 2 - fh), vw - 2, fh);
      }
      ctx.strokeStyle = isOverflowing ? '#d97706' : '#334155';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    ctx.fillStyle = highlighted ? '#1e3a8a' : '#1f242b';
    ctx.font = '700 8.5px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(count === 2 ? '2×40m³' : '1×40m³', cx, y + h - 6.5);
    ctx.restore();
  }

  private drawDropPreview(vp: ViewportTransform, state: DrainageMapRenderState): void {
    const active =
      state.dragState?.isDragging && state.dragState.hoverTargetRoofId
        ? { roofId: state.dragState.hoverTargetRoofId, text: state.dragState.previewText }
        : state.armedMove?.hoverTargetRoofId
          ? { roofId: state.armedMove.hoverTargetRoofId, text: state.armedMove.previewText }
          : null;
    if (!active || !active.text) return;

    const { ctx } = this;
    const fp = this.dataset.footprints[active.roofId];
    const [rx, ry] = toRoofPoint(fp.centroidMeters, fp.schematicHeightM, vp);

    ctx.save();
    ctx.font = '700 11px system-ui, -apple-system, sans-serif';
    const tw = ctx.measureText(active.text).width + 16;
    const px = Math.max(10, Math.min(vp.width - tw - 10, rx - tw / 2));
    const py = Math.max(12, ry - 48);
    drawRoundedRect(ctx, px, py, tw, 24, 4);
    ctx.fillStyle = '#1e3a8a';
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(active.text, px + tw / 2, py + 12.5);
    ctx.restore();
  }

  private drawHoverTooltip(state: DrainageMapRenderState): void {
    const tip = state.hoverTooltip;
    if (!tip || !tip.text) return;

    const { ctx } = this;
    ctx.save();
    ctx.font = '600 11px system-ui, -apple-system, sans-serif';
    const tw = ctx.measureText(tip.text).width + 14;
    const th = 22;
    const px = Math.max(8, Math.min(this.cssWidth - tw - 8, tip.x + 12));
    const py = Math.max(8, Math.min(this.cssHeight - th - 8, tip.y - 28));

    drawRoundedRect(ctx, px, py, tw, th, 4);
    ctx.fillStyle = 'rgba(31, 36, 43, 0.94)';
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(tip.text, px + 7, py + th / 2 + 0.5);
    ctx.restore();
  }

  private drawMapFurniture(vp: ViewportTransform): void {
    const { ctx } = this;
    ctx.save();
    const barPx = 100 * vp.scale;
    const barX = 14;
    const barY = vp.height - 14;
    ctx.strokeStyle = '#4b5563';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(barX, barY - 4);
    ctx.lineTo(barX, barY);
    ctx.lineTo(barX + barPx, barY);
    ctx.lineTo(barX + barPx, barY - 4);
    ctx.stroke();

    ctx.fillStyle = '#374151';
    ctx.font = '700 10px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText('100 m · Brampton 1m contours', barX, barY - 5);

    const nx = 20;
    const ny = 22;
    ctx.strokeStyle = '#4b5563';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(nx, ny + 6);
    ctx.lineTo(nx, ny - 6);
    ctx.lineTo(nx - 3, ny - 1.5);
    ctx.moveTo(nx, ny - 6);
    ctx.lineTo(nx + 3, ny - 1.5);
    ctx.stroke();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText('N', nx, ny + 8);
    ctx.restore();
  }
}
