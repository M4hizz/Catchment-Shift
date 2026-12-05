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
  readonly available: boolean;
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
  readonly available: boolean;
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
  readonly unusedCapacityM3: number;
  readonly fillRatio: number;
}

export type ComparisonResult =
  | {
      readonly eligible: true;
      readonly eligibleCount: number;
      readonly finalRainfallMm: number;
      readonly playbackRainfallMm: number;
      readonly baselineAssignment: TankAssignment;
      readonly optimizedAssignment: TankAssignment;
      readonly baselineFinal: LayoutEvaluation;
      readonly optimizedFinal: LayoutEvaluation;
      readonly baselinePlayback: LayoutEvaluation;
      readonly optimizedPlayback: LayoutEvaluation;
      readonly captureDifferenceFinalM3: number;
      readonly captureDifferencePlaybackM3: number;
      readonly isTieFinal: boolean;
      readonly isTiePlayback: boolean;
    }
  | {
      readonly eligible: false;
      readonly eligibleCount: number;
      readonly finalRainfallMm: number;
      readonly playbackRainfallMm: number;
      readonly emptyEvaluation: LayoutEvaluation;
    };

export type ThresholdInsight =
  | {
      readonly kind: 'insufficient_sites';
      readonly roofId: RoofId;
    }
  | {
      readonly kind: 'unavailable';
      readonly roofId: RoofId;
      readonly lossIfExcludedM3: number;
      readonly layoutWithRoofAvailable: TankAssignment;
      readonly layoutCurrent: TankAssignment;
    }
  | {
      readonly kind: 'no_switch';
      readonly roofId: RoofId;
      readonly currentAssignment: TankAssignment;
      readonly currentTankCount: number;
    }
  | {
      readonly kind: 'threshold';
      readonly roofId: RoofId;
      readonly currentSharePct: number;
      readonly belowMaxPct: number;
      readonly aboveMinPct: number;
      readonly approxThresholdPct: number;
      readonly belowAssignment: TankAssignment;
      readonly aboveAssignment: TankAssignment;
      readonly belowTankCount: number;
      readonly aboveTankCount: number;
      readonly secondTankTargetBelow: RoofId;
      readonly secondTankTargetAbove: RoofId;
    };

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

export function getTankCount(assignment: TankAssignment | null, roofId: RoofId): number {
  if (!assignment) return 0;
  if (assignment.primary === roofId) return 2;
  if (assignment.secondary === roofId) return 1;
  return 0;
}

export function formatLayoutLabel(assignment: TankAssignment): string {
  return `${assignment.primary}×2 + ${assignment.secondary}×1`;
}

export function isSameLayout(a: TankAssignment | null, b: TankAssignment | null): boolean {
  if (!a || !b) return a === b;
  return a.primary === b.primary && a.secondary === b.secondary;
}

export function getEligibleRoofs(roofs: readonly RoofAssumption[]): RoofAssumption[] {
  return roofs.filter((roof) => roof.available);
}

/**
 * Biggest-roofs-first baseline respecting site availability.
 * Returns null if fewer than two roofs are available.
 */
export function selectBiggestRoofsBaseline(
  roofs: readonly RoofAssumption[],
): TankAssignment | null {
  const eligible = getEligibleRoofs(roofs);
  if (eligible.length < 2) {
    return null;
  }

  const sorted = [...eligible].sort((a, b) => {
    if (b.areaM2 !== a.areaM2) return b.areaM2 - a.areaM2;
    return a.id.localeCompare(b.id);
  });

  return {
    primary: sorted[0].id,
    secondary: sorted[1].id,
  };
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
      available: roof.available,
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
    available: roof.available,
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
  assignment: TankAssignment | null,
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
  const unusedCapacityM3 = Math.max(0, totalCapacityM3 - totalCapturedM3);
  const fillRatio = totalCapacityM3 > 0 ? totalCapturedM3 / totalCapacityM3 : 0;

  return {
    assignment: assignment ?? BASELINE_LAYOUT,
    roofs: roofResults,
    totalRunoffM3,
    totalConnectedRunoffM3,
    totalCapturedM3,
    totalBypassM3,
    totalOverflowM3,
    totalUncapturedM3,
    totalCapacityM3,
    unusedCapacityM3,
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
  baselineOverride?: TankAssignment,
): LayoutEvaluation | null {
  const eligible = getEligibleRoofs(roofs);
  if (eligible.length < 2) {
    return null;
  }

  const baseline = baselineOverride ?? selectBiggestRoofsBaseline(roofs)!;
  const candidates = generateCandidateLayouts(eligible.map((r) => r.id));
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
): ComparisonResult {
  const eligibleCount = getEligibleRoofs(roofs).length;
  const baselineAssignment = selectBiggestRoofsBaseline(roofs);
  const optimizedFinal = solveOptimalLayout(roofs, finalRainfallMm, params);

  if (!baselineAssignment || !optimizedFinal) {
    return {
      eligible: false,
      eligibleCount,
      finalRainfallMm,
      playbackRainfallMm,
      emptyEvaluation: evaluateLayout(roofs, null, playbackRainfallMm, params),
    };
  }

  const optimizedAssignment = optimizedFinal.assignment;
  const baselineFinal = evaluateLayout(roofs, baselineAssignment, finalRainfallMm, params);
  const baselinePlayback = evaluateLayout(roofs, baselineAssignment, playbackRainfallMm, params);
  const optimizedPlayback = evaluateLayout(
    roofs,
    optimizedAssignment,
    playbackRainfallMm,
    params,
  );

  const captureDifferenceFinalM3 =
    optimizedFinal.totalCapturedM3 - baselineFinal.totalCapturedM3;
  const captureDifferencePlaybackM3 =
    optimizedPlayback.totalCapturedM3 - baselinePlayback.totalCapturedM3;

  return {
    eligible: true,
    eligibleCount,
    finalRainfallMm,
    playbackRainfallMm,
    baselineAssignment,
    optimizedAssignment,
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

/**
 * Computes how much capture is lost by excluding `excludedRoofId` relative to
 * making that roof available (holding rainfall, shares, and other site availability fixed).
 */
export function computeExclusionLoss(
  roofs: readonly RoofAssumption[],
  excludedRoofId: RoofId,
  rainfallMm: number,
  params: ModelParams,
): {
  readonly lossM3: number;
  readonly withAvailable: LayoutEvaluation;
  readonly current: LayoutEvaluation;
} | null {
  const current = solveOptimalLayout(roofs, rainfallMm, params);
  if (!current) return null;

  const restoredRoofs = roofs.map((r) =>
    r.id === excludedRoofId ? { ...r, available: true } : r,
  );
  const withAvailable = solveOptimalLayout(restoredRoofs, rainfallMm, params);
  if (!withAvailable) return null;

  return {
    lossM3: Math.max(0, withAvailable.totalCapturedM3 - current.totalCapturedM3),
    withAvailable,
    current,
  };
}

/**
 * Sweeps the selected roof's connectable share from 0% to 100% in 1% steps using the
 * solver to identify the approximate threshold where the optimal layout switches.
 */
export function analyzeShareThreshold(
  roofs: readonly RoofAssumption[],
  selectedRoofId: RoofId,
  rainfallMm: number,
  params: ModelParams,
): ThresholdInsight {
  const selectedRoof = roofs.find((r) => r.id === selectedRoofId);
  const currentOpt = solveOptimalLayout(roofs, rainfallMm, params);

  if (!selectedRoof) {
    return { kind: 'insufficient_sites', roofId: selectedRoofId };
  }

  if (!selectedRoof.available) {
    const restoredRoofs = roofs.map((r) =>
      r.id === selectedRoofId ? { ...r, available: true } : r,
    );
    const withAvailable = solveOptimalLayout(restoredRoofs, rainfallMm, params);
    if (!currentOpt || !withAvailable) {
      return { kind: 'insufficient_sites', roofId: selectedRoofId };
    }
    return {
      kind: 'unavailable',
      roofId: selectedRoofId,
      lossIfExcludedM3: Math.max(0, withAvailable.totalCapturedM3 - currentOpt.totalCapturedM3),
      layoutWithRoofAvailable: withAvailable.assignment,
      layoutCurrent: currentOpt.assignment,
    };
  }

  if (!currentOpt) {
    return { kind: 'insufficient_sites', roofId: selectedRoofId };
  }

  const currentSharePct = Math.round(clampShare(selectedRoof.connectableShare) * 100);
  const sweepAssignments: TankAssignment[] = [];

  for (let pct = 0; pct <= 100; pct++) {
    const sweptRoofs = roofs.map((r) =>
      r.id === selectedRoofId ? { ...r, connectableShare: pct / 100 } : r,
    );
    const opt = solveOptimalLayout(sweptRoofs, rainfallMm, params)!;
    sweepAssignments.push(opt.assignment);
  }

  interface Transition {
    readonly belowMaxPct: number;
    readonly aboveMinPct: number;
    readonly belowAssignment: TankAssignment;
    readonly aboveAssignment: TankAssignment;
    readonly involvesSecondTank: boolean;
    readonly distanceToCurrent: number;
  }

  const transitions: Transition[] = [];
  for (let pct = 1; pct <= 100; pct++) {
    const prev = sweepAssignments[pct - 1];
    const next = sweepAssignments[pct];
    if (!isSameLayout(prev, next)) {
      const prevCount = getTankCount(prev, selectedRoofId);
      const nextCount = getTankCount(next, selectedRoofId);
      const involvesSecondTank =
        (prevCount === 1 && nextCount === 2) || (prevCount === 2 && nextCount === 1);
      transitions.push({
        belowMaxPct: pct - 1,
        aboveMinPct: pct,
        belowAssignment: prev,
        aboveAssignment: next,
        involvesSecondTank,
        distanceToCurrent: Math.abs(pct - currentSharePct),
      });
    }
  }

  if (transitions.length === 0) {
    return {
      kind: 'no_switch',
      roofId: selectedRoofId,
      currentAssignment: currentOpt.assignment,
      currentTankCount: getTankCount(currentOpt.assignment, selectedRoofId),
    };
  }

  // Prefer transitions that shift the second tank onto/off this roof if reasonably near,
  // otherwise pick the transition closest to the current share.
  transitions.sort((a, b) => {
    if (a.involvesSecondTank !== b.involvesSecondTank) {
      return a.involvesSecondTank ? -1 : 1;
    }
    return a.distanceToCurrent - b.distanceToCurrent;
  });

  const chosen = transitions[0];
  return {
    kind: 'threshold',
    roofId: selectedRoofId,
    currentSharePct,
    belowMaxPct: chosen.belowMaxPct,
    aboveMinPct: chosen.aboveMinPct,
    approxThresholdPct: chosen.aboveMinPct,
    belowAssignment: chosen.belowAssignment,
    aboveAssignment: chosen.aboveAssignment,
    belowTankCount: getTankCount(chosen.belowAssignment, selectedRoofId),
    aboveTankCount: getTankCount(chosen.aboveAssignment, selectedRoofId),
    secondTankTargetBelow: chosen.belowAssignment.primary,
    secondTankTargetAbove: chosen.aboveAssignment.primary,
  };
}
