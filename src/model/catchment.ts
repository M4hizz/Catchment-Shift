import type { RoofId } from '../data/scenario';

export interface ModelParams {
  readonly runoffCoefficient: number;
  readonly tankCapacityM3: number;
}

export interface RoofAssumption {
  readonly id: RoofId;
  readonly objectId: number;
  readonly areaM2: number;
  readonly connectableShare: number;
}

export interface TankAssignment {
  readonly primary: RoofId;
  readonly secondary: RoofId;
}

export interface RoofEvaluation {
  readonly id: RoofId;
  readonly objectId: number;
  readonly areaM2: number;
  readonly connectableShare: number;
  readonly tankCount: number;
  readonly capacityM3: number;
  readonly runoffM3: number;
  readonly connectedRunoffM3: number;
  readonly capturedM3: number;
  readonly bypassM3: number;
  readonly overflowM3: number;
  readonly uncapturedM3: number;
  readonly fillRatio: number;
}

export interface LayoutEvaluation {
  readonly assignment: TankAssignment;
  readonly roofs: Record<RoofId, RoofEvaluation>;
  readonly totalRunoffM3: number;
  readonly totalConnectedRunoffM3: number;
  readonly totalCapturedM3: number;
  readonly totalBypassM3: number;
  readonly totalOverflowM3: number;
  readonly totalUncapturedM3: number;
  readonly totalCapacityM3: number;
  readonly fillRatio: number;
}

export interface ComparisonEvaluation {
  readonly finalRainfallMm: number;
  readonly playbackRainfallMm: number;
  readonly baselineFinal: LayoutEvaluation;
  readonly optimizedFinal: LayoutEvaluation;
  readonly baselinePlayback: LayoutEvaluation;
  readonly optimizedPlayback: LayoutEvaluation;
  readonly captureDifferenceFinalM3: number;
  readonly captureDifferencePlaybackM3: number;
  readonly isTieFinal: boolean;
  readonly isTiePlayback: boolean;
}

export const BASELINE_LAYOUT: TankAssignment = {
  primary: 'A',
  secondary: 'B',
};

export const TIE_EPSILON = 1e-6;

export function clampShare(share: number): number {
  if (!Number.isFinite(share)) return 0;
  return Math.max(0, Math.min(1, share));
}

export function clampRainfall(rainfallMm: number, min = 0, max = 40): number {
  if (!Number.isFinite(rainfallMm)) return min;
  return Math.max(min, Math.min(max, rainfallMm));
}

export function getTankCount(assignment: TankAssignment, roofId: RoofId): number {
  if (assignment.primary === roofId) return 2;
  if (assignment.secondary === roofId) return 1;
  return 0;
}

export function formatLayoutLabel(assignment: TankAssignment): string {
  return `${assignment.primary}×2 + ${assignment.secondary}×1`;
}

export function isSameLayout(a: TankAssignment, b: TankAssignment): boolean {
  return a.primary === b.primary && a.secondary === b.secondary;
}

export function evaluateRoof(
  roof: RoofAssumption,
  rainfallMm: number,
  tankCount: number,
  params: ModelParams,
): RoofEvaluation {
  const safeRain = Math.max(0, Number.isFinite(rainfallMm) ? rainfallMm : 0);
  const share = clampShare(roof.connectableShare);
  const runoffM3 = roof.areaM2 * (safeRain / 1000) * params.runoffCoefficient;
  const capacityM3 = tankCount * params.tankCapacityM3;

  if (tankCount > 0) {
    const connectedRunoffM3 = runoffM3 * share;
    const capturedM3 = Math.min(connectedRunoffM3, capacityM3);
    const bypassM3 = runoffM3 - connectedRunoffM3;
    const overflowM3 = connectedRunoffM3 - capturedM3;
    const uncapturedM3 = runoffM3 - capturedM3;
    const fillRatio = capacityM3 > 0 ? capturedM3 / capacityM3 : 0;

    return {
      id: roof.id,
      objectId: roof.objectId,
      areaM2: roof.areaM2,
      connectableShare: share,
      tankCount,
      capacityM3,
      runoffM3,
      connectedRunoffM3,
      capturedM3,
      bypassM3,
      overflowM3,
      uncapturedM3,
      fillRatio,
    };
  }

  return {
    id: roof.id,
    objectId: roof.objectId,
    areaM2: roof.areaM2,
    connectableShare: share,
    tankCount: 0,
    capacityM3: 0,
    runoffM3,
    connectedRunoffM3: 0,
    capturedM3: 0,
    bypassM3: runoffM3,
    overflowM3: 0,
    uncapturedM3: runoffM3,
    fillRatio: 0,
  };
}

export function evaluateLayout(
  roofs: readonly RoofAssumption[],
  assignment: TankAssignment,
  rainfallMm: number,
  params: ModelParams,
): LayoutEvaluation {
  const roofResults = {} as Record<RoofId, RoofEvaluation>;
  let totalRunoffM3 = 0;
  let totalConnectedRunoffM3 = 0;
  let totalCapturedM3 = 0;
  let totalBypassM3 = 0;
  let totalOverflowM3 = 0;
  let totalCapacityM3 = 0;

  for (const roof of roofs) {
    const tankCount = getTankCount(assignment, roof.id);
    const result = evaluateRoof(roof, rainfallMm, tankCount, params);
    roofResults[roof.id] = result;
    totalRunoffM3 += result.runoffM3;
    totalConnectedRunoffM3 += result.connectedRunoffM3;
    totalCapturedM3 += result.capturedM3;
    totalBypassM3 += result.bypassM3;
    totalOverflowM3 += result.overflowM3;
    totalCapacityM3 += result.capacityM3;
  }

  const totalUncapturedM3 = totalRunoffM3 - totalCapturedM3;
  const fillRatio = totalCapacityM3 > 0 ? totalCapturedM3 / totalCapacityM3 : 0;

  return {
    assignment,
    roofs: roofResults,
    totalRunoffM3,
    totalConnectedRunoffM3,
    totalCapturedM3,
    totalBypassM3,
    totalOverflowM3,
    totalUncapturedM3,
    totalCapacityM3,
    fillRatio,
  };
}

export function generateCandidateLayouts(roofIds: readonly RoofId[]): TankAssignment[] {
  const candidates: TankAssignment[] = [];
  for (const primary of roofIds) {
    for (const secondary of roofIds) {
      if (primary !== secondary) {
        candidates.push({ primary, secondary });
      }
    }
  }
  return candidates;
}

export function solveOptimalLayout(
  roofs: readonly RoofAssumption[],
  rainfallMm: number,
  params: ModelParams,
  baseline: TankAssignment = BASELINE_LAYOUT,
): LayoutEvaluation {
  const candidates = generateCandidateLayouts(roofs.map((r) => r.id));
  const evaluations = candidates.map((assignment) =>
    evaluateLayout(roofs, assignment, rainfallMm, params),
  );

  let maxCaptured = -Infinity;
  for (const evaluation of evaluations) {
    if (evaluation.totalCapturedM3 > maxCaptured) {
      maxCaptured = evaluation.totalCapturedM3;
    }
  }

  const tiedBest = evaluations.filter(
    (evaluation) => maxCaptured - evaluation.totalCapturedM3 <= TIE_EPSILON,
  );

  const baselineWin = tiedBest.find((evaluation) =>
    isSameLayout(evaluation.assignment, baseline),
  );
  if (baselineWin) {
    return baselineWin;
  }

  tiedBest.sort((a, b) => {
    const primaryDiff = a.assignment.primary.localeCompare(b.assignment.primary);
    if (primaryDiff !== 0) return primaryDiff;
    return a.assignment.secondary.localeCompare(b.assignment.secondary);
  });

  return tiedBest[0];
}

export function evaluateComparison(
  roofs: readonly RoofAssumption[],
  finalRainfallMm: number,
  playbackRainfallMm: number,
  params: ModelParams,
  baseline: TankAssignment = BASELINE_LAYOUT,
): ComparisonEvaluation {
  const baselineFinal = evaluateLayout(roofs, baseline, finalRainfallMm, params);
  const optimizedFinal = solveOptimalLayout(roofs, finalRainfallMm, params, baseline);

  const baselinePlayback = evaluateLayout(roofs, baseline, playbackRainfallMm, params);
  const optimizedPlayback = evaluateLayout(
    roofs,
    optimizedFinal.assignment,
    playbackRainfallMm,
    params,
  );

  const captureDifferenceFinalM3 =
    optimizedFinal.totalCapturedM3 - baselineFinal.totalCapturedM3;
  const captureDifferencePlaybackM3 =
    optimizedPlayback.totalCapturedM3 - baselinePlayback.totalCapturedM3;

  return {
    finalRainfallMm,
    playbackRainfallMm,
    baselineFinal,
    optimizedFinal,
    baselinePlayback,
    optimizedPlayback,
    captureDifferenceFinalM3,
    captureDifferencePlaybackM3,
    isTieFinal: Math.abs(captureDifferenceFinalM3) <= TIE_EPSILON,
    isTiePlayback: Math.abs(captureDifferencePlaybackM3) <= TIE_EPSILON,
  };
}
