import type {
  FootprintGeometryDataset,
  Point2D,
  ProjectedFootprint,
  Ring2D,
} from '../data/geometryLoader';
import type { RoofId } from '../data/scenario';
import {
  formatLayoutLabel,
  type LayoutEvaluation,
  type RoofComparisonDelta,
  type RoofEvaluation,
  type TankAssignment,
  type TankRole,
} from '../model/catchment';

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

export interface NeighborhoodRenderState {
  readonly layout: LayoutEvaluation;
  readonly previousLayout: LayoutEvaluation | null;
  readonly colorBlendProgress: number;
  readonly maxRoofRunoffM3: number;
  readonly hasValidPlan: boolean;
  readonly selectedRoofId: RoofId | null;
  readonly hoveredRoofId: RoofId | null;
  readonly hoveredTankRole: TankRole | null;
  readonly dragState: DragState | null;
  readonly armedMove: ArmedMoveState | null;
  readonly tankMoveTransition: TankMoveTransition | null;
  readonly affectedDeltas: Record<RoofId, RoofComparisonDelta> | null;
}

export type HitResult =
  | { readonly kind: 'tank'; readonly role: TankRole; readonly roofId: RoofId }
  | { readonly kind: 'roof'; readonly roofId: RoofId }
  | null;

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
const HEIGHT_PX_SCALE = 0.78;
const ROOF_ORDER: readonly RoofId[] = ['A', 'B', 'C', 'D'];

const CALLOUT_OFFSETS: Record<RoofId, { dx: number; dy: number }> = {
  A: { dx: -114, dy: 0 },
  B: { dx: -102, dy: -46 },
  C: { dx: -24, dy: 58 },
  D: { dx: 102, dy: 8 },
};

function easeOutCubic(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - clamped, 3);
}

function lerpChannel(a: number, b: number, t: number): number {
  return Math.round(a + (b - a) * Math.max(0, Math.min(1, t)));
}

function lerpRgb(
  c0: readonly [number, number, number],
  c1: readonly [number, number, number],
  t: number,
): string {
  return `rgb(${lerpChannel(c0[0], c1[0], t)}, ${lerpChannel(c0[1], c1[1], t)}, ${lerpChannel(c0[2], c1[2], t)})`;
}

function formatSignedM3(value: number): string {
  if (Math.abs(value) < 0.05) return '0.0 m³';
  const prefix = value < 0 ? '−' : '+';
  return `${prefix}${Math.abs(value).toFixed(1)} m³`;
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
  const padLeft = 110;
  const padRight = 110;
  const padTop = 94;
  const padBottom = 104;

  const usableW = Math.max(200, width - padLeft - padRight);
  const usableH = Math.max(200, height - padTop - padBottom);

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

export class NeighborhoodMapCanvas {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly dataset: FootprintGeometryDataset;
  private cssWidth = 1280;
  private cssHeight = 720;

  constructor(canvas: HTMLCanvasElement, dataset: FootprintGeometryDataset) {
    const context = canvas.getContext('2d');
    if (!context) {
      throw new Error('Could not initialize 2D canvas context');
    }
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

  public getRoofScreenAnchor(roofId: RoofId): Point2D {
    const vp = computeViewport(this.dataset, this.cssWidth, this.cssHeight);
    const fp = this.dataset.footprints[roofId];
    return toRoofPoint(fp.centroidMeters, fp.schematicHeightM, vp);
  }

  private getTankTrayRect(
    roofId: RoofId,
    role: TankRole,
    vp: ViewportTransform,
  ): TankTrayRect {
    const fp = this.dataset.footprints[roofId];
    const [cx, cy] = toRoofPoint(fp.centroidMeters, fp.schematicHeightM, vp);
    const isPrimary = role === 'primary';
    const w = isPrimary ? 54 : 42;
    const h = 44;
    // Offset slightly upward/above the roof badge so both roof letter and tanks read clearly
    return {
      role,
      roofId,
      cx,
      cy: cy - 30,
      w,
      h,
    };
  }

  public hitTest(
    clientX: number,
    clientY: number,
    assignment: TankAssignment | null,
    hasValidPlan: boolean,
  ): HitResult {
    const rect = this.canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const vp = computeViewport(this.dataset, this.cssWidth, this.cssHeight);

    // 1. Check draggable tank group trays first
    if (hasValidPlan && assignment) {
      const trays: TankTrayRect[] = [
        this.getTankTrayRect(assignment.primary, 'primary', vp),
        this.getTankTrayRect(assignment.secondary, 'secondary', vp),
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

    // 2. Check elevated candidate roof polygons (sorted south-to-north for visual front priority)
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
    }

    // 3. Fallback proximity to roof badge or callout
    for (const roofId of sortedRoofs) {
      const fp = this.dataset.footprints[roofId];
      const [rx, ry] = toRoofPoint(fp.centroidMeters, fp.schematicHeightM, vp);
      if (Math.hypot(x - rx, y - ry) <= 20) {
        return { kind: 'roof', roofId };
      }
      const off = CALLOUT_OFFSETS[roofId];
      if (Math.abs(x - (rx + off.dx)) <= 56 && Math.abs(y - (ry + off.dy)) <= 20) {
        return { kind: 'roof', roofId };
      }
    }

    return null;
  }

  public render(state: NeighborhoodRenderState): void {
    const { ctx } = this;
    const w = this.cssWidth;
    const h = this.cssHeight;
    const vp = computeViewport(this.dataset, w, h);

    ctx.clearRect(0, 0, w, h);

    // Warm architectural neighbourhood canvas (no graph-paper grid)
    ctx.fillStyle = '#ece8de';
    ctx.fillRect(0, 0, w, h);

    this.drawStreets(vp);
    this.drawContextBuildings(vp);
    this.drawStreetLabels(vp);
    this.drawCandidateBuildings(vp, state);
    this.drawRoofLabelsAndCallouts(vp, state);
    if (state.hasValidPlan) {
      this.drawTankGroups(vp, state);
    }
    this.drawDropPreview(vp, state);
    this.drawMapFurniture(vp);

    if (this.dataset.mode === 'schematic') {
      ctx.save();
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      drawRoundedRect(ctx, 16, h - 44, 112, 22, 4);
      ctx.fill();
      ctx.strokeStyle = '#c5bfb2';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = '#374151';
      ctx.font = '600 11px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText('Schematic view', 24, h - 33);
      ctx.restore();
    }
  }

  private drawStreets(vp: ViewportTransform): void {
    const { ctx } = this;
    const streets = this.dataset.contextStreets ?? [];
    if (streets.length === 0) return;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Outer muted casing
    ctx.strokeStyle = '#dbd5c7';
    ctx.lineWidth = Math.max(6, 11 * vp.scale);
    for (const street of streets) {
      for (const path of street.pathsMeters) {
        ctx.beginPath();
        path.forEach((pt, idx) => {
          const [gx, gy] = toGroundPoint(pt, vp);
          if (idx === 0) ctx.moveTo(gx, gy);
          else ctx.lineTo(gx, gy);
        });
        ctx.stroke();
      }
    }

    // Inner road ribbon
    ctx.strokeStyle = '#f8f6f0';
    ctx.lineWidth = Math.max(4, 7.5 * vp.scale);
    for (const street of streets) {
      for (const path of street.pathsMeters) {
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

  private drawStreetLabels(vp: ViewportTransform): void {
    const { ctx } = this;
    const streets = this.dataset.contextStreets ?? [];
    if (streets.length === 0) return;

    ctx.save();
    const labeled = new Set<string>();
    const placedBoxes: Array<{ x: number; y: number; w: number; h: number }> = [];

    for (const street of streets) {
      const name = street.name;
      if (
        !name ||
        name === 'PRIVATE RD' ||
        name === 'PROPOSED COLLECTOR' ||
        name.includes('DRIVEWAY') ||
        labeled.has(name)
      ) {
        continue;
      }
      const path = street.pathsMeters[0];
      if (!path || path.length < 2) continue;

      let bestSeg: { mx: number; my: number; angle: number; len: number } | null = null;
      for (let i = 0; i < path.length - 1; i++) {
        const [x0, y0] = toGroundPoint(path[i], vp);
        const [x1, y1] = toGroundPoint(path[i + 1], vp);
        const mx = (x0 + x1) / 2;
        const my = (y0 + y1) / 2;
        // Keep street labels clear of top HUD cards, right panel area, and bottom scrubber
        if (mx < 90 || mx > vp.width - 350 || my < 105 || my > vp.height - 82) continue;
        const len = Math.hypot(x1 - x0, y1 - y0);
        if (!bestSeg || len > bestSeg.len) {
          let angle = Math.atan2(y1 - y0, x1 - x0);
          if (angle > Math.PI / 2) angle -= Math.PI;
          if (angle < -Math.PI / 2) angle += Math.PI;
          bestSeg = { mx, my, angle, len };
        }
      }

      if (!bestSeg || bestSeg.len < 42) continue;

      ctx.font = '700 10px system-ui, -apple-system, sans-serif';
      const labelW = ctx.measureText(name).width + 12;
      const box = { x: bestSeg.mx - labelW / 2, y: bestSeg.my - 9, w: labelW, h: 18 };
      const collides = placedBoxes.some(
        (b) =>
          box.x < b.x + b.w &&
          box.x + box.w > b.x &&
          box.y < b.y + b.h &&
          box.y + box.h > b.y,
      );
      if (collides) continue;

      labeled.add(name);
      placedBoxes.push(box);

      ctx.save();
      ctx.translate(bestSeg.mx, bestSeg.my);
      ctx.rotate(bestSeg.angle);
      ctx.fillStyle = '#5f5b52';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.strokeStyle = 'rgba(248, 246, 240, 0.94)';
      ctx.lineWidth = 3.5;
      ctx.strokeText(name, 0, 0);
      ctx.fillText(name, 0, 0);
      ctx.restore();
    }

    ctx.restore();
  }

  private drawContextBuildings(vp: ViewportTransform): void {
    const { ctx } = this;
    const buildings = this.dataset.contextBuildings ?? [];
    if (buildings.length === 0) return;

    ctx.save();
    for (const b of buildings) {
      const ring = b.ringsMeters[0];
      if (!ring || ring.length < 3) continue;

      // Skip buildings far outside viewport for crisp performance
      const [gx0, gy0] = toGroundPoint(ring[0], vp);
      if (gx0 < -150 || gx0 > vp.width + 150 || gy0 < -150 || gy0 > vp.height + 150) {
        continue;
      }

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
        if (idx === 0) ctx.moveTo(x + 4, y + 4);
        else ctx.lineTo(x + 4, y + 4);
      });
      ctx.closePath();
      ctx.fillStyle = 'rgba(31, 36, 43, 0.14)';
      ctx.fill();
      ctx.restore();
    }

    // Draw south/front-facing walls (where screen edge turns downward)
    ctx.save();
    ctx.fillStyle = wallFill;
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = 0.8;
    for (let i = 0; i < groundPts.length - 1; i++) {
      const [gx0, gy0] = groundPts[i];
      const [gx1, gy1] = groundPts[i + 1];
      const [rx0, ry0] = roofPts[i];
      const [rx1, ry1] = roofPts[i + 1];

      // Draw wall quad cleanly
      ctx.beginPath();
      ctx.moveTo(gx0, gy0);
      ctx.lineTo(gx1, gy1);
      ctx.lineTo(rx1, ry1);
      ctx.lineTo(rx0, ry0);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();

    // Elevated roof top polygon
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

  private getRoofColor(roofId: RoofId, state: NeighborhoodRenderState): string {
    const currentRoof = state.layout.roofs[roofId];
    if (!currentRoof.available) return '#e5e0d4';

    const scaleMax = Math.max(1, state.maxRoofRunoffM3);
    const ratioNow = Math.min(1, currentRoof.uncapturedM3 / scaleMax);

    let effectiveRatio = ratioNow;
    if (state.previousLayout && state.colorBlendProgress < 1) {
      const prevRoof = state.previousLayout.roofs[roofId];
      const ratioPrev = Math.min(1, prevRoof.uncapturedM3 / scaleMax);
      const t = easeOutCubic(state.colorBlendProgress);
      effectiveRatio = ratioPrev + (ratioNow - ratioPrev) * t;
    }

    // Shared roof-level uncaptured runoff scale: light slate-stone (low uncaptured) -> rich amber (high uncaptured)
    if (currentRoof.tankCount > 0 && currentRoof.capturedM3 > 0.05 && currentRoof.uncapturedM3 < currentRoof.runoffM3 * 0.45) {
      return lerpRgb([214, 228, 248], [224, 152, 62], effectiveRatio);
    }
    return lerpRgb([238, 233, 222], [217, 128, 34], effectiveRatio * 0.88);
  }

  private drawCandidateBuildings(vp: ViewportTransform, state: NeighborhoodRenderState): void {
    const { ctx } = this;

    // Sort back-to-front (north to south) so tilted buildings overlap naturally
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
      const evalRoof = state.layout.roofs[roofId];
      const isSelected = state.selectedRoofId === roofId;
      const isHovered = state.hoveredRoofId === roofId;
      const isExcluded = !evalRoof.available;

      const isValidDropTarget =
        activeSourceRoof !== null && !isExcluded && roofId !== activeSourceRoof;
      const isDropHover = isValidDropTarget && hoverTargetRoof === roofId;

      const roofFill = this.getRoofColor(roofId, state);
      const wallFill = isExcluded
        ? '#cbc5b8'
        : evalRoof.tankCount > 0
          ? '#93a3b8'
          : '#b5ab99';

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

        // Excluded diagonal hatch
        if (isExcluded) {
          ctx.save();
          ctx.beginPath();
          roofPts.forEach(([x, y], idx) => {
            if (idx === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          });
          ctx.closePath();
          ctx.clip();
          ctx.strokeStyle = 'rgba(107, 114, 128, 0.42)';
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

        // Outline highlight for selection, hover, or valid drop target
        ctx.save();
        ctx.beginPath();
        roofPts.forEach(([x, y], idx) => {
          if (idx === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.closePath();
        ctx.lineJoin = 'round';

        if (isDropHover) {
          ctx.strokeStyle = '#1d4ed8';
          ctx.lineWidth = 3.5;
        } else if (isValidDropTarget) {
          ctx.strokeStyle = '#2563eb';
          ctx.lineWidth = 2.4;
          ctx.setLineDash([6, 4]);
        } else if (isSelected) {
          ctx.strokeStyle = '#111827';
          ctx.lineWidth = 3;
        } else if (isHovered) {
          ctx.strokeStyle = '#1f2937';
          ctx.lineWidth = 2.2;
        } else if (isExcluded) {
          ctx.strokeStyle = '#9ca3af';
          ctx.lineWidth = 1.6;
          ctx.setLineDash([4, 4]);
        } else {
          ctx.strokeStyle = '#374151';
          ctx.lineWidth = 1.6;
        }
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  private drawRoofLabelsAndCallouts(vp: ViewportTransform, state: NeighborhoodRenderState): void {
    const { ctx } = this;

    for (const roofId of ROOF_ORDER) {
      const fp = this.dataset.footprints[roofId];
      const evalRoof = state.layout.roofs[roofId];
      const [rx, ry] = toRoofPoint(fp.centroidMeters, fp.schematicHeightM, vp);
      const isSelected = state.selectedRoofId === roofId;
      const isExcluded = !evalRoof.available;

      // Roof letter circle + schematic height tag
      ctx.save();
      const radius = 13.5;
      ctx.beginPath();
      ctx.arc(rx, ry, radius, 0, Math.PI * 2);
      ctx.fillStyle = isExcluded ? '#f3f4f6' : isSelected ? '#111827' : '#ffffff';
      ctx.fill();
      ctx.lineWidth = isSelected ? 2 : 1.5;
      ctx.strokeStyle = isExcluded ? '#6b7280' : '#1f242b';
      ctx.stroke();

      ctx.fillStyle = isExcluded ? '#6b7280' : isSelected ? '#ffffff' : '#111827';
      ctx.font = '800 13px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(roofId, rx, ry + 0.5);

      // Schematic height micro-tag cleanly below badge
      const htLabel = isExcluded
        ? 'Excluded'
        : `~${fp.schematicHeightM.toFixed(1)}m h`;
      ctx.font = '600 9.5px system-ui, -apple-system, sans-serif';
      const hw = ctx.measureText(htLabel).width + 8;
      drawRoundedRect(ctx, rx - hw / 2, ry + radius + 3, hw, 14, 3);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
      ctx.fill();
      ctx.strokeStyle = isExcluded ? '#9ca3af' : '#cfc9bc';
      ctx.lineWidth = 0.8;
      ctx.stroke();
      ctx.fillStyle = isExcluded ? '#4b5563' : '#4b5563';
      ctx.fillText(htLabel, rx, ry + radius + 10.5);
      ctx.restore();

      // Callout beside each roof showing uncaptured/captured quantities + any recent change delta
      const off = CALLOUT_OFFSETS[roofId];
      const ax = Math.max(76, Math.min(vp.width - 76, rx + off.dx));
      const ay = Math.max(74, Math.min(vp.height - 64, ry + off.dy));

      const delta = state.affectedDeltas?.[roofId];
      const hasDelta = delta && Math.abs(delta.uncapturedDeltaM3) >= 0.05;

      let line1 = '';
      let line2 = '';
      let borderCol = '#b9b2a3';
      let bgCol = 'rgba(255, 255, 255, 0.95)';
      let textCol = '#1f242b';

      if (isExcluded) {
        line1 = `${roofId} · Unavailable`;
        line2 = `${evalRoof.runoffM3.toFixed(1)} m³ uncaptured`;
      } else if (hasDelta && delta) {
        line1 = `${roofId} ${formatSignedM3(delta.uncapturedDeltaM3)} uncap.`;
        line2 = `${evalRoof.capturedM3.toFixed(1)} m³ cap. · ${evalRoof.uncapturedM3.toFixed(1)} m³ uncap.`;
        if (delta.uncapturedDeltaM3 < 0) {
          borderCol = '#1d4ed8';
          bgCol = 'rgba(239, 246, 255, 0.96)';
          textCol = '#1e3a8a';
        } else {
          borderCol = '#d97706';
          bgCol = 'rgba(255, 251, 235, 0.96)';
          textCol = '#92400e';
        }
      } else if (evalRoof.tankCount > 0) {
        line1 = `${roofId} · ${evalRoof.capturedM3.toFixed(1)} m³ captured`;
        line2 = `${evalRoof.uncapturedM3.toFixed(1)} m³ uncaptured`;
        borderCol = '#1d4ed8';
      } else {
        line1 = `${roofId} · ${evalRoof.uncapturedM3.toFixed(1)} m³ uncap.`;
        line2 = '0 tanks';
      }

      ctx.save();
      ctx.strokeStyle = 'rgba(75, 85, 99, 0.4)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(rx, ry);
      ctx.lineTo(ax, ay);
      ctx.stroke();

      ctx.font = '700 11.5px system-ui, -apple-system, sans-serif';
      const w1 = ctx.measureText(line1).width;
      ctx.font = '600 10px system-ui, -apple-system, sans-serif';
      const w2 = ctx.measureText(line2).width;
      const bw = Math.max(w1, w2) + 14;
      const bh = 32;
      const bx = ax - bw / 2;
      const by = ay - bh / 2;

      drawRoundedRect(ctx, bx, by, bw, bh, 5);
      ctx.fillStyle = bgCol;
      ctx.fill();
      ctx.strokeStyle = isSelected ? '#111827' : borderCol;
      ctx.lineWidth = isSelected ? 1.8 : 1.2;
      ctx.stroke();

      ctx.fillStyle = textCol;
      ctx.font = '700 11.5px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(line1, ax, by + 10.5);

      ctx.fillStyle = '#4b5563';
      ctx.font = '600 10px system-ui, -apple-system, sans-serif';
      ctx.fillText(line2, ax, by + 23);
      ctx.restore();
    }
  }

  private drawTankGroups(vp: ViewportTransform, state: NeighborhoodRenderState): void {
    const assignment = state.layout.assignment;

    if (state.tankMoveTransition && state.tankMoveTransition.progress < 1) {
      const t = easeOutCubic(state.tankMoveTransition.progress);
      for (const role of ['primary', 'secondary'] as const) {
        const fromRoof =
          role === 'primary'
            ? state.tankMoveTransition.from.primary
            : state.tankMoveTransition.from.secondary;
        const toRoof =
          role === 'primary'
            ? state.tankMoveTransition.to.primary
            : state.tankMoveTransition.to.secondary;

        const rFrom = this.getTankTrayRect(fromRoof, role, vp);
        const rTo = this.getTankTrayRect(toRoof, role, vp);
        const lift = Math.sin(Math.PI * t) * 20;
        const cx = rFrom.cx + (rTo.cx - rFrom.cx) * t;
        const cy = rFrom.cy + (rTo.cy - rFrom.cy) * t - lift;
        const evalRoof = state.layout.roofs[toRoof];
        this.drawSingleTray(cx, cy, role, evalRoof, false, true);
      }
      return;
    }

    const roles: Array<{ role: TankRole; roofId: RoofId }> = [
      { role: 'primary', roofId: assignment.primary },
      { role: 'secondary', roofId: assignment.secondary },
    ];

    for (const { role, roofId } of roles) {
      const tray = this.getTankTrayRect(roofId, role, vp);
      const evalRoof = state.layout.roofs[roofId];
      const isDragged =
        state.dragState?.isDragging && state.dragState.role === role;
      const isArmed = state.armedMove?.role === role;
      const isHovered = state.hoveredTankRole === role;

      if (isDragged && state.dragState) {
        // Subtle ghost on origin roof + live tray under pointer
        this.drawSingleTray(tray.cx, tray.cy, role, evalRoof, false, false, true);
        this.drawSingleTray(
          state.dragState.pointerX,
          state.dragState.pointerY,
          role,
          evalRoof,
          true,
          true,
        );
      } else {
        this.drawSingleTray(
          tray.cx,
          tray.cy,
          role,
          evalRoof,
          isArmed || isHovered,
          isArmed,
        );
      }
    }
  }

  private drawSingleTray(
    cx: number,
    cy: number,
    role: TankRole,
    evalRoof: RoofEvaluation,
    highlighted: boolean,
    elevated: boolean,
    ghost = false,
  ): void {
    const { ctx } = this;
    const count = role === 'primary' ? 2 : 1;
    const w = count === 2 ? 54 : 42;
    const h = 44;
    const x = cx - w / 2;
    const y = cy - h / 2;

    ctx.save();
    if (ghost) ctx.globalAlpha = 0.35;

    if (elevated) {
      ctx.shadowColor = 'rgba(17, 24, 39, 0.22)';
      ctx.shadowBlur = 10;
      ctx.shadowOffsetY = 4;
    }

    drawRoundedRect(ctx, x, y, w, h, 6);
    ctx.fillStyle = highlighted ? '#eff6ff' : '#ffffff';
    ctx.fill();

    ctx.shadowColor = 'transparent';
    ctx.strokeStyle = highlighted ? '#1d4ed8' : '#334155';
    ctx.lineWidth = highlighted ? 2 : 1.4;
    ctx.stroke();

    // Draw 1 or 2 tank vessels inside the draggable tray
    const vesselW = 14;
    const vesselH = 22;
    const spacing = 19;
    const startX = count === 2 ? cx - spacing / 2 : cx;
    const vesselY = cy - 4 - vesselH / 2;
    const fillRatio = Math.max(0, Math.min(1, evalRoof.fillRatio));
    const isOverflowing = evalRoof.overflowM3 > 0.05;

    for (let i = 0; i < count; i++) {
      const vx = startX + i * spacing - vesselW / 2;
      drawRoundedRect(ctx, vx, vesselY, vesselW, vesselH, 3);
      ctx.fillStyle = '#f3f4f6';
      ctx.fill();

      if (fillRatio > 0) {
        ctx.save();
        drawRoundedRect(ctx, vx + 1, vesselY + 1, vesselW - 2, vesselH - 2, 2);
        ctx.clip();
        const innerH = vesselH - 2;
        const fh = innerH * fillRatio;
        ctx.fillStyle = '#1d4ed8';
        ctx.fillRect(vx + 1, vesselY + 1 + (innerH - fh), vesselW - 2, fh);
        ctx.restore();
      }

      drawRoundedRect(ctx, vx, vesselY, vesselW, vesselH, 3);
      ctx.strokeStyle = isOverflowing ? '#d97706' : '#334155';
      ctx.lineWidth = 1.2;
      ctx.stroke();

      if (isOverflowing) {
        ctx.fillStyle = '#d97706';
        ctx.fillRect(vx + 2, vesselY - 2.5, vesselW - 4, 2.5);
      }
    }

    // Concise tray label (e.g. "2×40m³" or "1×40m³") so meaning doesn't rely on color
    ctx.fillStyle = highlighted ? '#1e3a8a' : '#1f242b';
    ctx.font = '700 9px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(count === 2 ? '2×40 m³' : '1×40 m³', cx, y + h - 7.5);

    ctx.restore();
  }

  private drawDropPreview(vp: ViewportTransform, state: NeighborhoodRenderState): void {
    const activePreview =
      state.dragState?.isDragging && state.dragState.hoverTargetRoofId
        ? {
            roofId: state.dragState.hoverTargetRoofId,
            text: state.dragState.previewText,
          }
        : state.armedMove?.hoverTargetRoofId
          ? {
              roofId: state.armedMove.hoverTargetRoofId,
              text: state.armedMove.previewText,
            }
          : null;

    if (!activePreview || !activePreview.text) return;

    const { ctx } = this;
    const fp = this.dataset.footprints[activePreview.roofId];
    const [rx, ry] = toRoofPoint(fp.centroidMeters, fp.schematicHeightM, vp);

    ctx.save();
    ctx.font = '700 11.5px system-ui, -apple-system, sans-serif';
    const tw = ctx.measureText(activePreview.text).width + 18;
    const th = 26;
    const px = Math.max(12, Math.min(vp.width - tw - 12, rx - tw / 2));
    const py = Math.max(66, ry - 48);

    drawRoundedRect(ctx, px, py, tw, th, 5);
    ctx.fillStyle = '#1e3a8a';
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(activePreview.text, px + tw / 2, py + th / 2 + 0.5);
    ctx.restore();
  }

  private drawMapFurniture(vp: ViewportTransform): void {
    const { ctx } = this;
    ctx.save();

    // 100 m scale bar bottom-left (above bottom scrubber bar)
    const barPx = 100 * vp.scale;
    const barX = 18;
    const barY = vp.height - 64;
    ctx.strokeStyle = '#4b5563';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(barX, barY - 4);
    ctx.lineTo(barX, barY);
    ctx.lineTo(barX + barPx, barY);
    ctx.lineTo(barX + barPx, barY - 4);
    ctx.stroke();

    ctx.fillStyle = '#374151';
    ctx.font = '700 10.5px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText('100 m · Tilted site view', barX, barY - 6);

    // North compass top-left (below floating header)
    const nx = 26;
    const ny = 84;
    ctx.strokeStyle = '#4b5563';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(nx, ny + 7);
    ctx.lineTo(nx, ny - 7);
    ctx.lineTo(nx - 3.5, ny - 2);
    ctx.moveTo(nx, ny - 7);
    ctx.lineTo(nx + 3.5, ny - 2);
    ctx.stroke();
    ctx.fillStyle = '#374151';
    ctx.font = '700 10px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText('N', nx, ny + 9);

    ctx.restore();
  }
}

export { formatLayoutLabel };
