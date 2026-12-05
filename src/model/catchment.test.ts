import { describe, expect, it } from 'vitest';
import { SCENARIO_DEFAULTS, SCENARIO_ROOFS } from '../data/scenario';
import {
  BASELINE_LAYOUT,
  analyzeShareThreshold,
  computeExclusionLoss,
  computeLayoutDeltas,
  evaluateComparison,
  evaluateLayout,
  generateCandidateLayouts,
  previewTankTransfer,
  reconcileAssignmentWithAvailability,
  selectBiggestRoofsBaseline,
  solveOptimalLayout,
  transferTankGroup,
  type RoofAssumption,
} from './catchment';

const DEFAULT_ROOFS: RoofAssumption[] = SCENARIO_ROOFS.map((roof) => ({
  id: roof.id,
  objectId: roof.objectId,
  areaM2: roof.areaM2,
  connectableShare: roof.defaultConnectableShare,
  available: true,
}));

const DEFAULT_PARAMS = {
  runoffCoefficient: SCENARIO_DEFAULTS.runoffCoefficient,
  tankCapacityM3: SCENARIO_DEFAULTS.tankCapacityM3,
};

describe('catchment model', () => {
  it('evaluates all 12 ordered pairs of distinct roofs', () => {
    const candidates = generateCandidateLayouts(DEFAULT_ROOFS.map((r) => r.id));
    expect(candidates).toHaveLength(12);
    for (const pair of candidates) {
      expect(pair.primary).not.toBe(pair.secondary);
    }
  });

  it('matches expected 10 mm baseline, optimized, unused capacity, and roof C totals', () => {
    const comparison = evaluateComparison(DEFAULT_ROOFS, 10, 10, DEFAULT_PARAMS);
    expect(comparison.eligible).toBe(true);
    if (!comparison.eligible) return;

    expect(comparison.baselineFinal.totalRunoffM3).toBeCloseTo(476.676, 6);
    expect(comparison.optimizedFinal.totalRunoffM3).toBeCloseTo(476.676, 6);

    expect(comparison.baselineFinal.assignment).toEqual(BASELINE_LAYOUT);
    expect(comparison.baselineFinal.totalCapturedM3).toBeCloseTo(68.6646, 6);
    expect(comparison.baselineFinal.unusedCapacityM3).toBeCloseTo(51.3354, 6);

    expect(comparison.optimizedFinal.assignment).toEqual({
      primary: 'C',
      secondary: 'D',
    });
    expect(comparison.optimizedFinal.totalCapturedM3).toBeCloseTo(120, 6);
    expect(comparison.optimizedFinal.unusedCapacityM3).toBeCloseTo(0, 6);
    expect(comparison.captureDifferenceFinalM3).toBeCloseTo(51.3354, 6);
    expect(comparison.isTieFinal).toBe(false);

    const roofC = comparison.optimizedFinal.roofs.C;
    expect(roofC.tankCount).toBe(2);
    expect(roofC.runoffM3).toBeCloseTo(107.073, 3);
    expect(roofC.connectedRunoffM3).toBeCloseTo(91.012, 3);
    expect(roofC.capturedM3).toBeCloseTo(80, 6);
    expect(roofC.bypassM3).toBeCloseTo(16.06095, 5);
    expect(roofC.overflowM3).toBeCloseTo(11.01205, 5);
  });

  it('ties at 30 mm with 120 m3 captured and retains baseline on tie-break', () => {
    const comparison = evaluateComparison(DEFAULT_ROOFS, 30, 30, DEFAULT_PARAMS);
    expect(comparison.eligible).toBe(true);
    if (!comparison.eligible) return;

    expect(comparison.baselineFinal.totalCapturedM3).toBeCloseTo(120, 6);
    expect(comparison.optimizedFinal.totalCapturedM3).toBeCloseTo(120, 6);
    expect(comparison.optimizedFinal.assignment).toEqual(BASELINE_LAYOUT);
    expect(comparison.captureDifferenceFinalM3).toBeCloseTo(0, 6);
    expect(comparison.isTieFinal).toBe(true);
  });

  it('handles 0 mm rainfall cleanly with no NaN or invalid percentages', () => {
    const comparison = evaluateComparison(DEFAULT_ROOFS, 0, 0, DEFAULT_PARAMS);
    expect(comparison.eligible).toBe(true);
    if (!comparison.eligible) return;

    expect(comparison.baselineFinal.totalRunoffM3).toBe(0);
    expect(comparison.baselineFinal.totalCapturedM3).toBe(0);
    expect(comparison.optimizedFinal.totalCapturedM3).toBe(0);
    expect(comparison.baselineFinal.unusedCapacityM3).toBe(120);
    expect(comparison.baselineFinal.fillRatio).toBe(0);
    expect(comparison.optimizedFinal.fillRatio).toBe(0);
    expect(comparison.isTieFinal).toBe(true);
    expect(comparison.optimizedFinal.assignment).toEqual(BASELINE_LAYOUT);

    for (const roof of Object.values(comparison.optimizedFinal.roofs)) {
      expect(Number.isFinite(roof.fillRatio)).toBe(true);
      expect(Number.isNaN(roof.fillRatio)).toBe(false);
      expect(roof.fillRatio).toBe(0);
    }
  });

  it('conserves runoff mass (captured + uncaptured === runoff) for every layout and roof', () => {
    const candidates = generateCandidateLayouts(DEFAULT_ROOFS.map((r) => r.id));
    for (const rain of [0, 5, 10, 22.5, 30, 40]) {
      for (const candidate of candidates) {
        const result = evaluateLayout(DEFAULT_ROOFS, candidate, rain, DEFAULT_PARAMS);
        expect(result.totalCapturedM3 + result.totalUncapturedM3).toBeCloseTo(
          result.totalRunoffM3,
          9,
        );
        for (const roof of Object.values(result.roofs)) {
          expect(roof.capturedM3 + roof.uncapturedM3).toBeCloseTo(roof.runoffM3, 9);
          expect(roof.bypassM3 + roof.overflowM3).toBeCloseTo(roof.uncapturedM3, 9);
        }
      }
    }
  });

  it('excludes unavailable roofs from baseline and optimizer, selecting D×2 + B×1 (100.8 m³) when C is excluded at 10 mm', () => {
    const withoutC: RoofAssumption[] = DEFAULT_ROOFS.map((roof) =>
      roof.id === 'C' ? { ...roof, available: false } : roof,
    );

    const comparison = evaluateComparison(withoutC, 10, 10, DEFAULT_PARAMS);
    expect(comparison.eligible).toBe(true);
    if (!comparison.eligible) return;

    expect(comparison.baselineAssignment).toEqual({ primary: 'A', secondary: 'B' });
    expect(comparison.optimizedAssignment).toEqual({ primary: 'D', secondary: 'B' });
    expect(comparison.optimizedFinal.totalCapturedM3).toBeCloseTo(100.7505, 4);
    expect(comparison.captureDifferenceFinalM3).toBeCloseTo(32.0859, 4);

    const loss = computeExclusionLoss(withoutC, 'C', 10, DEFAULT_PARAMS);
    expect(loss).not.toBeNull();
    expect(loss!.lossM3).toBeCloseTo(19.2495, 4);

    // Excluding A shifts baseline to the two largest remaining eligible roofs (B and C)
    const withoutA: RoofAssumption[] = DEFAULT_ROOFS.map((roof) =>
      roof.id === 'A' ? { ...roof, available: false } : roof,
    );
    expect(selectBiggestRoofsBaseline(withoutA)).toEqual({ primary: 'B', secondary: 'C' });
  });

  it('returns an ineligible state when fewer than two roofs are available', () => {
    const onlyOneAvailable: RoofAssumption[] = DEFAULT_ROOFS.map((roof) => ({
      ...roof,
      available: roof.id === 'D',
    }));

    expect(selectBiggestRoofsBaseline(onlyOneAvailable)).toBeNull();
    expect(solveOptimalLayout(onlyOneAvailable, 10, DEFAULT_PARAMS)).toBeNull();

    const comparison = evaluateComparison(onlyOneAvailable, 10, 10, DEFAULT_PARAMS);
    expect(comparison.eligible).toBe(false);
    expect(comparison.eligibleCount).toBe(1);
    if (!comparison.eligible) {
      expect(comparison.emptyEvaluation.totalCapturedM3).toBe(0);
    }

    const threshold = analyzeShareThreshold(onlyOneAvailable, 'D', 10, DEFAULT_PARAMS);
    expect(threshold.kind).toBe('insufficient_sites');
  });

  it('detects the ~60% threshold for roof C at 10 mm and switches to D×2 + C×1 (104.7 m³) at 50%', () => {
    const roofsAt50: RoofAssumption[] = DEFAULT_ROOFS.map((roof) =>
      roof.id === 'C' ? { ...roof, connectableShare: 0.5 } : roof,
    );

    const opt50 = solveOptimalLayout(roofsAt50, 10, DEFAULT_PARAMS);
    expect(opt50).not.toBeNull();
    expect(opt50!.assignment).toEqual({ primary: 'D', secondary: 'C' });
    expect(opt50!.totalCapturedM3).toBeCloseTo(104.7325, 4);

    const threshold = analyzeShareThreshold(DEFAULT_ROOFS, 'C', 10, DEFAULT_PARAMS);
    expect(threshold.kind).toBe('threshold');
    if (threshold.kind === 'threshold') {
      expect(threshold.belowMaxPct).toBe(60);
      expect(threshold.aboveMinPct).toBe(61);
      expect(threshold.belowAssignment).toEqual({ primary: 'D', secondary: 'C' });
      expect(threshold.aboveAssignment).toEqual({ primary: 'C', secondary: 'D' });
      expect(threshold.secondTankTargetBelow).toBe('D');
      expect(threshold.secondTankTargetAbove).toBe('C');
    }

    // When C is unavailable, threshold reports unavailable state with exclusion loss
    const withoutC: RoofAssumption[] = DEFAULT_ROOFS.map((roof) =>
      roof.id === 'C' ? { ...roof, available: false } : roof,
    );
    const unavailableThreshold = analyzeShareThreshold(withoutC, 'C', 10, DEFAULT_PARAMS);
    expect(unavailableThreshold.kind).toBe('unavailable');
    if (unavailableThreshold.kind === 'unavailable') {
      expect(unavailableThreshold.lossIfExcludedM3).toBeCloseTo(19.2495, 4);
    }
  });

  it('computes per-roof uncaptured runoff deltas at 10 mm and zero change at 30 mm tie', () => {
    const cmp10 = evaluateComparison(DEFAULT_ROOFS, 10, 10, DEFAULT_PARAMS);
    expect(cmp10.eligible).toBe(true);
    if (!cmp10.eligible) return;

    const deltas10 = computeLayoutDeltas(cmp10.baselineFinal, cmp10.optimizedFinal);
    expect(deltas10.byRoof.A.uncapturedDeltaM3).toBeCloseTo(32.6466, 4);
    expect(deltas10.byRoof.B.uncapturedDeltaM3).toBeCloseTo(36.018, 4);
    expect(deltas10.byRoof.C.uncapturedDeltaM3).toBeCloseTo(-80, 4);
    expect(deltas10.byRoof.D.uncapturedDeltaM3).toBeCloseTo(-40, 4);
    expect(deltas10.netUncapturedDeltaM3).toBeCloseTo(-51.3354, 4);

    const cmp30 = evaluateComparison(DEFAULT_ROOFS, 30, 30, DEFAULT_PARAMS);
    expect(cmp30.eligible).toBe(true);
    if (!cmp30.eligible) return;

    const deltas30 = computeLayoutDeltas(cmp30.baselineFinal, cmp30.optimizedFinal);
    expect(deltas30.netUncapturedDeltaM3).toBeCloseTo(0, 6);
    expect(deltas30.maxAbsRoofDeltaM3).toBeCloseTo(0, 6);
  });

  it('transfers 2-tank and 1-tank groups while preserving the 2+1 split', () => {
    // Move 2-tank group from A to D while keeping B fixed -> D×2 + B×1 (100.8 m³ at 10 mm)
    const afterMove = transferTankGroup(BASELINE_LAYOUT, 'primary', 'D');
    expect(afterMove).toEqual({ primary: 'D', secondary: 'B' });

    const preview = previewTankTransfer(DEFAULT_ROOFS, BASELINE_LAYOUT, 'primary', 'D', 10, DEFAULT_PARAMS);
    expect(preview.nextAssignment).toEqual({ primary: 'D', secondary: 'B' });
    expect(preview.nextCapturedM3).toBeCloseTo(100.7505, 4);
    expect(preview.captureDeltaM3).toBeCloseTo(32.0859, 4);

    // Dropping a group onto the roof holding the other group swaps them cleanly
    const swapped = transferTankGroup({ primary: 'D', secondary: 'B' }, 'primary', 'B');
    expect(swapped).toEqual({ primary: 'B', secondary: 'D' });

    // Excluding a roof holding tanks reconciles to eligible sites
    const withoutC: RoofAssumption[] = DEFAULT_ROOFS.map((r) =>
      r.id === 'C' ? { ...r, available: false } : r,
    );
    const reconciled = reconcileAssignmentWithAvailability(withoutC, { primary: 'C', secondary: 'D' });
    expect(reconciled).not.toBeNull();
    expect(reconciled!.primary).not.toBe('C');
    expect(reconciled!.secondary).toBe('D');
  });
});
