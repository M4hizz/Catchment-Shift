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
  readonly selectedRoofId: RoofId;
  readonly hoveredRoofId: RoofId | null;
  readonly tankMoveTransition: TankMoveTransition | null;
  readonly dimmed?: boolean;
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

const TANK_CLUSTER_OFFSETS: Record<RoofId, { dx: number; dy: number; captionOffsetY: number }> = {
  A: { dx: -86, dy: 8, captionOffsetY: 31 },
  B: { dx: -16, dy: -66, captionOffsetY: -31 },
  C: { dx: -16, dy: 64, captionOffsetY: 31 },
  D: { dx: 76, dy: 4, captionOffsetY: 31 },
};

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

function computeViewport(
  dataset: FootprintGeometryDataset,
  width: number,
  height: number,
): ViewportTransform {
  const padLeft = 64;
  const padRight = 76;
  const padTop = 76;
  const padBottom = 74;

  const usableW = Math.max(120, width - padLeft - padRight);
  const usableH = Math.max(120, height - padTop - padBottom);

  const { minX, maxX, minY, maxY } = dataset.boundsMeters;
  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);

  const scale = Math.min(usableW / spanX, usableH / spanY);
  const drawnW = spanX * scale;
  const drawnH = spanY * scale;

  const offsetX = padLeft + (usableW - drawnW) / 2 - minX * scale;
  // Canvas Y grows downward while north (+Y meters) goes upward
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
    Math.max(46, Math.min(vp.width - 46, centroid[0] + offset.dx)),
    Math.max(44, Math.min(vp.height - 46, centroid[1] + offset.dy)),
  ];
}

function getTankSlotsForAssignment(
  dataset: FootprintGeometryDataset,
  assignment: TankAssignment,
  vp: ViewportTransform,
): TankSlotSpec[] {
  const pCenter = getTankClusterCenter(dataset, assignment.primary, vp);
  const sCenter = getTankClusterCenter(dataset, assignment.secondary, vp);
  const tankSpacing = 30;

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
  private cssHeight = 360;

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

  public hitTest(clientX: number, clientY: number, assignment: TankAssignment): RoofId | null {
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

    // Also hit-test tank clusters and roof badges for comfortable clicking
    for (const roofId of ROOF_ORDER) {
      const centroid = toCanvasPoint(this.dataset.footprints[roofId].centroidMeters, vp);
      if (Math.hypot(x - centroid[0], y - centroid[1]) <= 22) {
        return roofId;
      }
      if (getTankCount(assignment, roofId) > 0) {
        const cluster = getTankClusterCenter(this.dataset, roofId, vp);
        if (Math.hypot(x - cluster[0], y - cluster[1]) <= 34) {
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

    // High-contrast dark backdrop
    ctx.fillStyle = '#09111c';
    ctx.fillRect(0, 0, w, h);

    this.drawGridAndScale(vp);
    this.drawFootprints(vp, state);
    this.drawRoofLabels(vp, state);
    this.drawTanks(vp, state);

    if (this.dataset.mode === 'schematic') {
      ctx.save();
      ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
      drawRoundedRect(ctx, 12, 12, 118, 24, 6);
      ctx.fill();
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = '#e2e8f0';
      ctx.font = '600 12px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText('Schematic view', 22, 24);
      ctx.restore();
    }

    if (state.dimmed) {
      ctx.fillStyle = 'rgba(9, 17, 28, 0.45)';
      ctx.fillRect(0, 0, w, h);
    }
  }

  private drawGridAndScale(vp: ViewportTransform): void {
    const { ctx } = this;
    ctx.save();
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.07)';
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
    const barX = 16;
    const barY = vp.height - 16;
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.55)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(barX, barY - 4);
    ctx.lineTo(barX, barY);
    ctx.lineTo(barX + barPx, barY);
    ctx.lineTo(barX + barPx, barY - 4);
    ctx.stroke();

    ctx.fillStyle = '#94a3b8';
    ctx.font = '600 11px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText('100 m', barX, barY - 6);

    // North indicator top-right
    const nx = vp.width - 24;
    const ny = 28;
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.55)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(nx, ny + 8);
    ctx.lineTo(nx, ny - 8);
    ctx.lineTo(nx - 4, ny - 2);
    ctx.moveTo(nx, ny - 8);
    ctx.lineTo(nx + 4, ny - 2);
    ctx.stroke();
    ctx.fillStyle = '#94a3b8';
    ctx.font = '700 10px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText('N', nx, ny + 10);

    ctx.restore();
  }

  private drawFootprints(vp: ViewportTransform, state: MapRenderState): void {
    const { ctx } = this;

    for (const roofId of ROOF_ORDER) {
      const fp = this.dataset.footprints[roofId];
      const evalRoof = state.layout.roofs[roofId];
      const isSelected = state.selectedRoofId === roofId;
      const isHovered = state.hoveredRoofId === roofId;
      const hasTanks = evalRoof.tankCount > 0;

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

      // Uncaptured runoff halo (amber) kept strictly around the roof edge
      if (evalRoof.uncapturedM3 > 0.01) {
        const uncapturedIntensity = Math.min(1, evalRoof.uncapturedM3 / 180);
        ctx.save();
        ctx.strokeStyle = `rgba(245, 158, 11, ${0.28 + 0.48 * uncapturedIntensity})`;
        ctx.lineWidth = 5 + 4 * uncapturedIntensity;
        ctx.lineJoin = 'round';
        ctx.stroke();
        ctx.restore();
      }

      // Roof polygon fill
      if (hasTanks && evalRoof.capturedM3 > 0.01) {
        ctx.fillStyle = isSelected ? '#16384d' : '#132d3f';
      } else {
        ctx.fillStyle = isSelected ? '#1b2b42' : '#152236';
      }
      ctx.fill();

      // Roof crisp border
      if (isSelected) {
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 2.6;
      } else if (isHovered) {
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 2.2;
      } else if (hasTanks) {
        ctx.strokeStyle = '#22d3ee';
        ctx.lineWidth = 1.8;
      } else {
        ctx.strokeStyle = '#64748b';
        ctx.lineWidth = 1.5;
      }
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.restore();
    }
  }

  private drawRoofLabels(vp: ViewportTransform, state: MapRenderState): void {
    const { ctx } = this;

    for (const roofId of ROOF_ORDER) {
      const fp = this.dataset.footprints[roofId];
      const [cx, cy] = toCanvasPoint(fp.centroidMeters, vp);
      const isSelected = state.selectedRoofId === roofId;
      const evalRoof = state.layout.roofs[roofId];

      ctx.save();
      const radius = 14;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.fillStyle = isSelected ? '#0284c7' : 'rgba(9, 17, 28, 0.92)';
      ctx.fill();
      ctx.lineWidth = isSelected ? 2 : 1.5;
      ctx.strokeStyle = isSelected
        ? '#e0f2fe'
        : evalRoof.tankCount > 0
          ? '#22d3ee'
          : '#94a3b8';
      ctx.stroke();

      ctx.fillStyle = '#f8fafc';
      ctx.font = '700 14px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(roofId, cx, cy + 0.5);
      ctx.restore();
    }
  }

  private drawTanks(vp: ViewportTransform, state: MapRenderState): void {
    const { ctx } = this;
    const transition = state.tankMoveTransition;

    if (transition && transition.progress < 1) {
      const t = easeOutCubic(transition.progress);
      const fromSlots = getTankSlotsForAssignment(this.dataset, transition.from, vp);
      const toSlots = getTankSlotsForAssignment(this.dataset, transition.to, vp);

      for (let i = 0; i < 3; i++) {
        const a = fromSlots[i].center;
        const b = toSlots[i].center;
        const arcLift = Math.sin(Math.PI * t) * 18;
        const x = a[0] + (b[0] - a[0]) * t;
        const y = a[1] + (b[1] - a[1]) * t - arcLift;

        const destRoof = state.layout.roofs[toSlots[i].roofId];
        const fillRatio = destRoof ? destRoof.fillRatio : 0;
        const isOverflowing = destRoof ? destRoof.overflowM3 > 0.01 : false;

        this.drawSingleTankIcon(x, y, fillRatio, isOverflowing, true);
      }
      return;
    }

    for (const roofId of ROOF_ORDER) {
      const evalRoof = state.layout.roofs[roofId];
      if (evalRoof.tankCount === 0) continue;

      const roofCenter = toCanvasPoint(this.dataset.footprints[roofId].centroidMeters, vp);
      const clusterCenter = getTankClusterCenter(this.dataset, roofId, vp);

      // Leader line from roof edge/centroid to tank cluster
      ctx.save();
      ctx.strokeStyle = 'rgba(34, 211, 238, 0.5)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(roofCenter[0], roofCenter[1]);
      ctx.lineTo(clusterCenter[0], clusterCenter[1]);
      ctx.stroke();
      ctx.restore();

      const spacing = 30;
      const startX =
        evalRoof.tankCount === 2 ? clusterCenter[0] - spacing / 2 : clusterCenter[0];

      for (let i = 0; i < evalRoof.tankCount; i++) {
        this.drawSingleTankIcon(
          startX + i * spacing,
          clusterCenter[1],
          evalRoof.fillRatio,
          evalRoof.overflowM3 > 0.01,
          false,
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
  ): void {
    const { ctx } = this;
    const tankW = 24;
    const tankH = 38;
    const x = cx - tankW / 2;
    const y = cy - tankH / 2;
    const clampedFill = Math.max(0, Math.min(1, fillRatio));

    ctx.save();

    // Subtle glow when moving or filled
    if (isMoving || clampedFill > 0.01) {
      ctx.shadowColor = isOverflowing
        ? 'rgba(245, 158, 11, 0.35)'
        : 'rgba(34, 211, 238, 0.32)';
      ctx.shadowBlur = isMoving ? 14 : 8;
    }

    // Tank body background
    drawRoundedRect(ctx, x, y, tankW, tankH, 5);
    ctx.fillStyle = '#070f1a';
    ctx.fill();

    // Clip interior for rising cyan water level
    ctx.save();
    drawRoundedRect(ctx, x + 1.5, y + 1.5, tankW - 3, tankH - 3, 4);
    ctx.clip();

    if (clampedFill > 0) {
      const innerH = tankH - 3;
      const fillH = innerH * clampedFill;
      const fillY = y + 1.5 + (innerH - fillH);

      const grad = ctx.createLinearGradient(0, fillY, 0, y + tankH);
      grad.addColorStop(0, '#22d3ee');
      grad.addColorStop(1, '#0891b2');
      ctx.fillStyle = grad;
      ctx.fillRect(x + 1.5, fillY, tankW - 3, fillH);

      // Meniscus highlight
      ctx.fillStyle = 'rgba(207, 250, 254, 0.85)';
      ctx.fillRect(x + 1.5, fillY, tankW - 3, 2);
    }

    ctx.restore();

    // Tank outline
    drawRoundedRect(ctx, x, y, tankW, tankH, 5);
    ctx.lineWidth = isMoving ? 2.2 : 1.75;
    ctx.strokeStyle = isOverflowing
      ? '#fbbf24'
      : clampedFill > 0
        ? '#22d3ee'
        : '#94a3b8';
    ctx.stroke();

    // Overflow amber cap indicator on full overflowing tanks
    if (isOverflowing) {
      ctx.fillStyle = '#f59e0b';
      drawRoundedRect(ctx, cx - 7, y - 4, 14, 4, 2);
      ctx.fill();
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
    ctx.font = '700 11.5px system-ui, -apple-system, sans-serif';
    const textW = ctx.measureText(text).width;
    const pillW = textW + 12;
    const pillH = 20;
    const px = Math.max(4, Math.min(this.cssWidth - pillW - 4, cx - pillW / 2));
    const py = Math.max(4, Math.min(this.cssHeight - pillH - 4, y - pillH / 2));

    drawRoundedRect(ctx, px, py, pillW, pillH, 5);
    ctx.fillStyle = 'rgba(9, 17, 28, 0.94)';
    ctx.fill();
    ctx.strokeStyle =
      evalRoof.overflowM3 > 0.01
        ? 'rgba(245, 158, 11, 0.8)'
        : evalRoof.capturedM3 > 0.01
          ? 'rgba(34, 211, 238, 0.7)'
          : 'rgba(148, 163, 184, 0.4)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle =
      evalRoof.overflowM3 > 0.01
        ? '#fde68a'
        : evalRoof.capturedM3 > 0.01
          ? '#a5f3fc'
          : '#cbd5e1';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, px + pillW / 2, py + pillH / 2 + 0.5);
    ctx.restore();
  }
}
