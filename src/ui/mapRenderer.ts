import type { FootprintGeometryDataset, Point2D } from '../data/geometryLoader';
import type { RoofId } from '../data/scenario';
import {
  getTankCount,
  type LayoutEvaluation,
  type RoofEvaluation,
  type TankAssignment,
} from '../model/catchment';

export interface TankMoveTransition {
  readonly from: TankAssignment;
  readonly to: TankAssignment;
  readonly progress: number;
}

export interface MapRenderState {
  readonly layout: LayoutEvaluation;
  readonly hasValidPlan: boolean;
  readonly hideTanks?: boolean;
  readonly selectedRoofId: RoofId;
  readonly hoveredRoofId: RoofId | null;
  readonly tankMoveTransition: TankMoveTransition | null;
  readonly isPlayingStorm: boolean;
  readonly animClockMs: number;
}

interface ViewportTransform {
  readonly scale: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly width: number;
  readonly height: number;
}

interface TankSlotSpec {
  readonly roofId: RoofId;
  readonly slotIndex: number;
  readonly center: Point2D;
}

const TANK_CLUSTER_OFFSETS: Record<
  RoofId,
  { dx: number; dy: number; captionOffsetY: number }
> = {
  A: { dx: -62, dy: -2, captionOffsetY: 31 },
  B: { dx: -52, dy: -44, captionOffsetY: -31 },
  C: { dx: -14, dy: 54, captionOffsetY: 30 },
  D: { dx: 70, dy: 2, captionOffsetY: 30 },
};

const ROOF_ORDER: readonly RoofId[] = ['A', 'B', 'C', 'D'];

const RAIN_STREAKS: ReadonlyArray<{ xFrac: number; yFrac: number; speed: number; len: number }> =
  Array.from({ length: 20 }, (_, i) => ({
    xFrac: ((i * 73 + 19) % 100) / 100,
    yFrac: ((i * 41 + 7) % 100) / 100,
    speed: 0.24 + (i % 4) * 0.04,
    len: 10 + (i % 3) * 4,
  }));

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

function computeViewport(
  dataset: FootprintGeometryDataset,
  width: number,
  height: number,
): ViewportTransform {
  const padLeft = 58;
  const padRight = 68;
  const padTop = 52;
  const padBottom = 56;

  const usableW = Math.max(120, width - padLeft - padRight);
  const usableH = Math.max(120, height - padTop - padBottom);

  const { minX, maxX, minY, maxY } = dataset.boundsMeters;
  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);

  const scale = Math.min(usableW / spanX, usableH / spanY);
  const drawnW = spanX * scale;
  const drawnH = spanY * scale;

  const offsetX = padLeft + (usableW - drawnW) / 2 - minX * scale;
  const offsetY = padTop + (usableH - drawnH) / 2 + maxY * scale;

  return { scale, offsetX, offsetY, width, height };
}

function toCanvasPoint(pt: Point2D, vp: ViewportTransform): Point2D {
  return [vp.offsetX + pt[0] * vp.scale, vp.offsetY - pt[1] * vp.scale];
}

function getTankClusterCenter(
  dataset: FootprintGeometryDataset,
  roofId: RoofId,
  vp: ViewportTransform,
): Point2D {
  const centroid = toCanvasPoint(dataset.footprints[roofId].centroidMeters, vp);
  const offset = TANK_CLUSTER_OFFSETS[roofId];
  return [
    Math.max(44, Math.min(vp.width - 44, centroid[0] + offset.dx)),
    Math.max(40, Math.min(vp.height - 42, centroid[1] + offset.dy)),
  ];
}

function getTankSlotsForAssignment(
  dataset: FootprintGeometryDataset,
  assignment: TankAssignment,
  vp: ViewportTransform,
): TankSlotSpec[] {
  const pCenter = getTankClusterCenter(dataset, assignment.primary, vp);
  const sCenter = getTankClusterCenter(dataset, assignment.secondary, vp);
  const tankSpacing = 28;

  return [
    {
      roofId: assignment.primary,
      slotIndex: 0,
      center: [pCenter[0] - tankSpacing / 2, pCenter[1]],
    },
    {
      roofId: assignment.primary,
      slotIndex: 1,
      center: [pCenter[0] + tankSpacing / 2, pCenter[1]],
    },
    {
      roofId: assignment.secondary,
      slotIndex: 0,
      center: [sCenter[0], sCenter[1]],
    },
  ];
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

export class FootprintMapCanvas {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly dataset: FootprintGeometryDataset;
  private cssWidth = 480;
  private cssHeight = 310;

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

  public hitTest(clientX: number, clientY: number, assignment: TankAssignment | null): RoofId | null {
    const rect = this.canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const vp = computeViewport(this.dataset, this.cssWidth, this.cssHeight);

    for (const roofId of ROOF_ORDER) {
      const fp = this.dataset.footprints[roofId];
      for (const ring of fp.ringsMeters) {
        const canvasRing = ring.map((pt) => toCanvasPoint(pt, vp));
        if (pointInRing(x, y, canvasRing)) {
          return roofId;
        }
      }
    }

    for (const roofId of ROOF_ORDER) {
      const centroid = toCanvasPoint(this.dataset.footprints[roofId].centroidMeters, vp);
      if (Math.hypot(x - centroid[0], y - centroid[1]) <= 20) {
        return roofId;
      }
      if (assignment && getTankCount(assignment, roofId) > 0) {
        const cluster = getTankClusterCenter(this.dataset, roofId, vp);
        if (Math.hypot(x - cluster[0], y - cluster[1]) <= 32) {
          return roofId;
        }
      }
    }

    return null;
  }

  public render(state: MapRenderState): void {
    const { ctx } = this;
    const w = this.cssWidth;
    const h = this.cssHeight;
    const vp = computeViewport(this.dataset, w, h);

    ctx.clearRect(0, 0, w, h);

    // Warm off-white municipal map paper
    ctx.fillStyle = '#f3efe6';
    ctx.fillRect(0, 0, w, h);

    this.drawGridAndScale(vp);
    this.drawFootprints(vp, state);
    this.drawBypassEffects(vp, state);
    if (state.hasValidPlan && !state.hideTanks) {
      this.drawSchematicConnectors(vp, state);
    }
    this.drawRoofLabels(vp, state);
    if (state.hasValidPlan && !state.hideTanks) {
      this.drawTanks(vp, state);
    }
    if (state.isPlayingStorm && state.layout.totalRunoffM3 > 0.01) {
      this.drawRainParticles(state.animClockMs);
    }

    if (this.dataset.mode === 'schematic') {
      ctx.save();
      ctx.fillStyle = '#ffffff';
      drawRoundedRect(ctx, 10, 10, 114, 22, 4);
      ctx.fill();
      ctx.strokeStyle = '#c5bfb2';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = '#374151';
      ctx.font = '600 11.5px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText('Schematic view', 18, 21);
      ctx.restore();
    }
  }

  private drawGridAndScale(vp: ViewportTransform): void {
    const { ctx } = this;
    ctx.save();
    ctx.strokeStyle = 'rgba(31, 36, 43, 0.065)';
    ctx.lineWidth = 1;

    const stepMeters = 100;
    const minGX = Math.floor((this.dataset.boundsMeters.minX - 150) / stepMeters) * stepMeters;
    const maxGX = Math.ceil((this.dataset.boundsMeters.maxX + 150) / stepMeters) * stepMeters;
    const minGY = Math.floor((this.dataset.boundsMeters.minY - 150) / stepMeters) * stepMeters;
    const maxGY = Math.ceil((this.dataset.boundsMeters.maxY + 150) / stepMeters) * stepMeters;

    for (let gx = minGX; gx <= maxGX; gx += stepMeters) {
      const [cx] = toCanvasPoint([gx, 0], vp);
      if (cx >= 0 && cx <= vp.width) {
        ctx.beginPath();
        ctx.moveTo(cx, 0);
        ctx.lineTo(cx, vp.height);
        ctx.stroke();
      }
    }
    for (let gy = minGY; gy <= maxGY; gy += stepMeters) {
      const [, cy] = toCanvasPoint([0, gy], vp);
      if (cy >= 0 && cy <= vp.height) {
        ctx.beginPath();
        ctx.moveTo(0, cy);
        ctx.lineTo(vp.width, cy);
        ctx.stroke();
      }
    }

    // 100 m scale bar bottom-left
    const barPx = 100 * vp.scale;
    const barX = 14;
    const barY = vp.height - 14;
    ctx.strokeStyle = '#6b7280';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(barX, barY - 4);
    ctx.lineTo(barX, barY);
    ctx.lineTo(barX + barPx, barY);
    ctx.lineTo(barX + barPx, barY - 4);
    ctx.stroke();

    ctx.fillStyle = '#4b5563';
    ctx.font = '600 10.5px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText('100 m', barX, barY - 5);

    // North indicator top-right
    const nx = vp.width - 20;
    const ny = 24;
    ctx.strokeStyle = '#6b7280';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(nx, ny + 7);
    ctx.lineTo(nx, ny - 7);
    ctx.lineTo(nx - 3.5, ny - 2);
    ctx.moveTo(nx, ny - 7);
    ctx.lineTo(nx + 3.5, ny - 2);
    ctx.stroke();
    ctx.fillStyle = '#4b5563';
    ctx.font = '700 10px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText('N', nx, ny + 9);

    ctx.restore();
  }

  private drawFootprints(vp: ViewportTransform, state: MapRenderState): void {
    const { ctx } = this;

    for (const roofId of ROOF_ORDER) {
      const fp = this.dataset.footprints[roofId];
      const evalRoof = state.layout.roofs[roofId];
      const isSelected = state.selectedRoofId === roofId;
      const isHovered = state.hoveredRoofId === roofId;
      const hasTanks = state.hasValidPlan && !state.hideTanks && evalRoof.tankCount > 0;
      const isExcluded = !evalRoof.available;

      ctx.save();
      ctx.beginPath();
      for (const ring of fp.ringsMeters) {
        ring.forEach((pt, idx) => {
          const [cx, cy] = toCanvasPoint(pt, vp);
          if (idx === 0) ctx.moveTo(cx, cy);
          else ctx.lineTo(cx, cy);
        });
        ctx.closePath();
      }

      if (isExcluded) {
        ctx.fillStyle = isSelected ? '#e8e4da' : '#ebe7de';
      } else if (isSelected) {
        ctx.fillStyle = '#dbe7f6';
      } else if (hasTanks) {
        ctx.fillStyle = '#dce3ec';
      } else {
        ctx.fillStyle = '#dfd9cd';
      }
      ctx.fill();

      // Diagonal hatching for excluded / unavailable sites
      if (isExcluded) {
        ctx.save();
        ctx.clip();
        ctx.strokeStyle = 'rgba(107, 114, 128, 0.34)';
        ctx.lineWidth = 1;
        const b = fp.boundsMeters;
        const [minX, maxY] = toCanvasPoint([b.minX, b.maxY], vp);
        const [maxX, minY] = toCanvasPoint([b.maxX, b.minY], vp);
        const span = maxX - minX + (minY - maxY);
        for (let offset = -span; offset <= span; offset += 8) {
          ctx.beginPath();
          ctx.moveTo(minX + offset, maxY);
          ctx.lineTo(minX + offset - (minY - maxY), minY);
          ctx.stroke();
        }
        ctx.restore();
      }

      ctx.lineJoin = 'round';
      if (isExcluded) {
        ctx.setLineDash([4, 3]);
        ctx.strokeStyle = isSelected ? '#1f2937' : '#9ca3af';
        ctx.lineWidth = isSelected ? 2 : 1.4;
      } else if (isSelected) {
        ctx.strokeStyle = '#1d4ed8';
        ctx.lineWidth = 2.4;
      } else if (isHovered) {
        ctx.strokeStyle = '#374151';
        ctx.lineWidth = 2;
      } else if (hasTanks) {
        ctx.strokeStyle = '#1e3a5f';
        ctx.lineWidth = 1.6;
      } else {
        ctx.strokeStyle = '#78716c';
        ctx.lineWidth = 1.3;
      }
      ctx.stroke();
      ctx.restore();
    }
  }

  /**
   * Draws distinct local amber bypass indicators along roof edges whenever
   * unconnectable/unconnected roof runoff leaves a building.
   */
  private drawBypassEffects(vp: ViewportTransform, state: MapRenderState): void {
    const { ctx } = this;
    const phase = (state.animClockMs % 1200) / 1200;

    for (const roofId of ROOF_ORDER) {
      const evalRoof = state.layout.roofs[roofId];
      if (evalRoof.bypassM3 <= 0.05) continue;

      const fp = this.dataset.footprints[roofId];
      const ring = fp.ringsMeters[0];
      if (!ring || ring.length < 3) continue;

      const centroid = toCanvasPoint(fp.centroidMeters, vp);
      const intensity = Math.min(1, evalRoof.bypassM3 / 120);

      ctx.save();
      // Subtle local amber edge highlight on the roof itself
      ctx.beginPath();
      ring.forEach((pt, idx) => {
        const [cx, cy] = toCanvasPoint(pt, vp);
        if (idx === 0) ctx.moveTo(cx, cy);
        else ctx.lineTo(cx, cy);
      });
      ctx.closePath();
      ctx.strokeStyle = `rgba(217, 119, 6, ${0.28 + 0.35 * intensity})`;
      ctx.lineWidth = 2.4;
      ctx.setLineDash([5, 5]);
      ctx.stroke();

      // Local bypass runoff ticks outward from 4 evenly-spaced roof perimeter vertices
      ctx.setLineDash([]);
      ctx.strokeStyle = `rgba(180, 83, 9, ${0.55 + 0.35 * intensity})`;
      ctx.lineWidth = 1.6;
      const step = Math.max(1, Math.floor((ring.length - 1) / 4));
      for (let i = 0; i < ring.length - 1; i += step) {
        const [vx, vy] = toCanvasPoint(ring[i], vp);
        const dx = vx - centroid[0];
        const dy = vy - centroid[1];
        const dist = Math.hypot(dx, dy) || 1;
        const ux = dx / dist;
        const uy = dy / dist;
        const drift = state.isPlayingStorm ? phase * 5 : 2;
        const startOffset = 2 + drift;
        const tickLen = 5 + 3 * intensity;

        ctx.beginPath();
        ctx.moveTo(vx + ux * startOffset, vy + uy * startOffset);
        ctx.lineTo(vx + ux * (startOffset + tickLen), vy + uy * (startOffset + tickLen));
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  /**
   * Draws visibly schematic double-line connectors from roofs to their assigned
   * tanks, with animated deep-blue flow dashes when connected water moves to storage.
   */
  private drawSchematicConnectors(vp: ViewportTransform, state: MapRenderState): void {
    if (state.tankMoveTransition && state.tankMoveTransition.progress < 1) {
      return;
    }

    const { ctx } = this;
    const flowOffset = -((state.animClockMs * 0.03) % 16);

    for (const roofId of ROOF_ORDER) {
      const evalRoof = state.layout.roofs[roofId];
      if (evalRoof.tankCount === 0) continue;

      const roofCenter = toCanvasPoint(this.dataset.footprints[roofId].centroidMeters, vp);
      const clusterCenter = getTankClusterCenter(this.dataset, roofId, vp);

      const dx = clusterCenter[0] - roofCenter[0];
      const dy = clusterCenter[1] - roofCenter[1];
      const len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len;
      const ny = dx / len;
      const halfChannel = 2.4;

      ctx.save();
      // Outer schematic channel rails
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(roofCenter[0] + nx * halfChannel, roofCenter[1] + ny * halfChannel);
      ctx.lineTo(clusterCenter[0] + nx * halfChannel, clusterCenter[1] + ny * halfChannel);
      ctx.moveTo(roofCenter[0] - nx * halfChannel, roofCenter[1] - ny * halfChannel);
      ctx.lineTo(clusterCenter[0] - nx * halfChannel, clusterCenter[1] - ny * halfChannel);
      ctx.stroke();

      // Connected water stream inside the schematic connector
      if (evalRoof.connectedRunoffM3 > 0.05) {
        ctx.strokeStyle = '#1d4ed8';
        ctx.lineWidth = 2.4;
        ctx.setLineDash([7, 6]);
        ctx.lineDashOffset = state.isPlayingStorm ? flowOffset : 0;
        ctx.beginPath();
        ctx.moveTo(roofCenter[0], roofCenter[1]);
        ctx.lineTo(clusterCenter[0], clusterCenter[1]);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  private drawRoofLabels(vp: ViewportTransform, state: MapRenderState): void {
    const { ctx } = this;

    for (const roofId of ROOF_ORDER) {
      const fp = this.dataset.footprints[roofId];
      const [cx, cy] = toCanvasPoint(fp.centroidMeters, vp);
      const evalRoof = state.layout.roofs[roofId];
      const isSelected = state.selectedRoofId === roofId;
      const isExcluded = !evalRoof.available;

      ctx.save();
      const radius = 12.5;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);

      if (isExcluded) {
        ctx.fillStyle = isSelected ? '#4b5563' : '#f3f4f6';
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = '#6b7280';
        ctx.stroke();
        ctx.fillStyle = isSelected ? '#ffffff' : '#6b7280';
      } else {
        ctx.fillStyle = isSelected ? '#1d4ed8' : '#ffffff';
        ctx.fill();
        ctx.lineWidth = isSelected ? 2 : 1.5;
        ctx.strokeStyle = isSelected ? '#1e3a8a' : '#374151';
        ctx.stroke();
        ctx.fillStyle = isSelected ? '#ffffff' : '#1f242b';
      }

      ctx.font = '700 13px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(roofId, cx, cy + 0.5);

      if (isExcluded) {
        const tag = 'Excluded';
        ctx.font = '700 9.5px system-ui, -apple-system, sans-serif';
        const tagW = ctx.measureText(tag).width + 8;
        const tx = cx - tagW / 2;
        const ty = cy + radius + 3;
        drawRoundedRect(ctx, tx, ty, tagW, 15, 3);
        ctx.fillStyle = '#ffffff';
        ctx.fill();
        ctx.strokeStyle = '#9ca3af';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = '#4b5563';
        ctx.fillText(tag, cx, ty + 8);
      }

      ctx.restore();
    }
  }

  private drawTanks(vp: ViewportTransform, state: MapRenderState): void {
    const transition = state.tankMoveTransition;

    if (transition && transition.progress < 1) {
      const t = easeOutCubic(transition.progress);
      const fromSlots = getTankSlotsForAssignment(this.dataset, transition.from, vp);
      const toSlots = getTankSlotsForAssignment(this.dataset, transition.to, vp);

      for (let i = 0; i < 3; i++) {
        const a = fromSlots[i].center;
        const b = toSlots[i].center;
        const arcLift = Math.sin(Math.PI * t) * 16;
        const x = a[0] + (b[0] - a[0]) * t;
        const y = a[1] + (b[1] - a[1]) * t - arcLift;

        const destRoof = state.layout.roofs[toSlots[i].roofId];
        const fillRatio = destRoof ? destRoof.fillRatio : 0;
        const isOverflowing = destRoof ? destRoof.overflowM3 > 0.01 : false;

        this.drawSingleTankIcon(x, y, fillRatio, isOverflowing, true, state.animClockMs);
      }
      return;
    }

    for (const roofId of ROOF_ORDER) {
      const evalRoof = state.layout.roofs[roofId];
      if (evalRoof.tankCount === 0) continue;

      const clusterCenter = getTankClusterCenter(this.dataset, roofId, vp);
      const spacing = 28;
      const startX =
        evalRoof.tankCount === 2 ? clusterCenter[0] - spacing / 2 : clusterCenter[0];

      for (let i = 0; i < evalRoof.tankCount; i++) {
        this.drawSingleTankIcon(
          startX + i * spacing,
          clusterCenter[1],
          evalRoof.fillRatio,
          evalRoof.overflowM3 > 0.05,
          false,
          state.animClockMs,
        );
      }

      this.drawTankClusterCaption(
        clusterCenter[0],
        clusterCenter[1] + TANK_CLUSTER_OFFSETS[roofId].captionOffsetY,
        evalRoof,
      );
    }
  }

  private drawSingleTankIcon(
    cx: number,
    cy: number,
    fillRatio: number,
    isOverflowing: boolean,
    isMoving: boolean,
    animClockMs: number,
  ): void {
    const { ctx } = this;
    const tankW = 22;
    const tankH = 36;
    const x = cx - tankW / 2;
    const y = cy - tankH / 2;
    const clampedFill = Math.max(0, Math.min(1, fillRatio));

    ctx.save();

    // Tank body background
    drawRoundedRect(ctx, x, y, tankW, tankH, 4);
    ctx.fillStyle = '#ffffff';
    ctx.fill();

    // Clip interior for deep-blue stored water level
    ctx.save();
    drawRoundedRect(ctx, x + 1.5, y + 1.5, tankW - 3, tankH - 3, 3);
    ctx.clip();

    if (clampedFill > 0) {
      const innerH = tankH - 3;
      const fillH = innerH * clampedFill;
      const fillY = y + 1.5 + (innerH - fillH);

      ctx.fillStyle = '#1d4ed8';
      ctx.fillRect(x + 1.5, fillY, tankW - 3, fillH);

      // Clean dark-navy water line
      ctx.fillStyle = '#1e3a8a';
      ctx.fillRect(x + 1.5, fillY, tankW - 3, 1.5);
    }

    ctx.restore();

    // Tank crisp outline
    drawRoundedRect(ctx, x, y, tankW, tankH, 4);
    ctx.lineWidth = isMoving ? 2.2 : 1.6;
    ctx.strokeStyle = isOverflowing
      ? '#b45309'
      : isMoving
        ? '#1d4ed8'
        : '#334155';
    ctx.stroke();

    // Distinct local overflow spill effect at the rim of a full overflowing tank
    if (isOverflowing) {
      const bob = Math.sin(animClockMs * 0.01) * 1.5;
      ctx.fillStyle = '#d97706';
      ctx.fillRect(x + 3, y - 3, tankW - 6, 3);

      // Left & right spill arcs staying local to the tank rim
      ctx.strokeStyle = '#d97706';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(x + 1, y + 1);
      ctx.quadraticCurveTo(x - 4, y + 4, x - 4, y + 10 + bob);
      ctx.moveTo(x + tankW - 1, y + 1);
      ctx.quadraticCurveTo(x + tankW + 4, y + 4, x + tankW + 4, y + 10 - bob);
      ctx.stroke();
    }

    ctx.restore();
  }

  private drawTankClusterCaption(
    cx: number,
    y: number,
    evalRoof: RoofEvaluation,
  ): void {
    const { ctx } = this;
    const text = `${evalRoof.capturedM3.toFixed(1)}/${evalRoof.capacityM3.toFixed(0)} m³`;
    ctx.save();
    ctx.font = '700 11px system-ui, -apple-system, sans-serif';
    const textW = ctx.measureText(text).width;
    const pillW = textW + 10;
    const pillH = 19;
    const px = Math.max(4, Math.min(this.cssWidth - pillW - 4, cx - pillW / 2));
    const py = Math.max(4, Math.min(this.cssHeight - pillH - 4, y - pillH / 2));

    drawRoundedRect(ctx, px, py, pillW, pillH, 4);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle =
      evalRoof.overflowM3 > 0.05
        ? '#d97706'
        : evalRoof.capturedM3 > 0.05
          ? '#1d4ed8'
          : '#9ca3af';
    ctx.lineWidth = 1.1;
    ctx.stroke();

    ctx.fillStyle =
      evalRoof.overflowM3 > 0.05
        ? '#92400e'
        : evalRoof.capturedM3 > 0.05
          ? '#1e3a8a'
          : '#374151';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, px + pillW / 2, py + pillH / 2 + 0.5);
    ctx.restore();
  }

  private drawRainParticles(animClockMs: number): void {
    const { ctx } = this;
    ctx.save();
    ctx.strokeStyle = 'rgba(29, 78, 216, 0.22)';
    ctx.lineWidth = 1.1;
    for (const streak of RAIN_STREAKS) {
      const y = ((streak.yFrac * this.cssHeight + animClockMs * streak.speed) % (this.cssHeight + 20)) - 10;
      const x = ((streak.xFrac * this.cssWidth - animClockMs * streak.speed * 0.22) % this.cssWidth + this.cssWidth) % this.cssWidth;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x - streak.len * 0.22, y + streak.len);
      ctx.stroke();
    }
    ctx.restore();
  }
}
