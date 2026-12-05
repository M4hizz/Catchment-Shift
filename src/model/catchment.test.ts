import { describe, expect, it } from 'vitest';
import { SCENARIO_DEFAULTS, SCENARIO_ROOFS } from '../data/scenario';
import {
  BASELINE_LAYOUT,
  evaluateComparison,
  evaluateLayout,
  generateCandidateLayouts,
  solveOptimalLayout,
  type RoofAssumption,
} from './catchment';

const DEFAULT_ROOFS: RoofAssumption[] = SCENARIO_ROOFS.map((roof) => ({
  id: roof.id,
  objectId: roof.objectId,
  areaM2: roof.areaM2,
  connectableShare: roof.defaultConnectableShare,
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

  it('matches expected 10 mm baseline, optimized, roof C, and runoff totals', () => {
    const comparison = evaluateComparison(DEFAULT_ROOFS, 10, 10, DEFAULT_PARAMS);

    expect(comparison.baselineFinal.totalRunoffM3).toBeCloseTo(476.676, 6);
    expect(comparison.optimizedFinal.totalRunoffM3).toBeCloseTo(476.676, 6);

    expect(comparison.baselineFinal.assignment).toEqual(BASELINE_LAYOUT);
    expect(comparison.baselineFinal.totalCapturedM3).toBeCloseTo(68.6646, 6);

    expect(comparison.optimizedFinal.assignment).toEqual({
      primary: 'C',
      secondary: 'D',
    });
    expect(comparison.optimizedFinal.totalCapturedM3).toBeCloseTo(120, 6);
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

    expect(comparison.baselineFinal.totalCapturedM3).toBeCloseTo(120, 6);
    expect(comparison.optimizedFinal.totalCapturedM3).toBeCloseTo(120, 6);
    expect(comparison.optimizedFinal.assignment).toEqual(BASELINE_LAYOUT);
    expect(comparison.captureDifferenceFinalM3).toBeCloseTo(0, 6);
    expect(comparison.isTieFinal).toBe(true);
  });

  it('handles 0 mm rainfall cleanly with no NaN or invalid percentages', () => {
    const comparison = evaluateComparison(DEFAULT_ROOFS, 0, 0, DEFAULT_PARAMS);

    expect(comparison.baselineFinal.totalRunoffM3).toBe(0);
    expect(comparison.baselineFinal.totalCapturedM3).toBe(0);
    expect(comparison.optimizedFinal.totalCapturedM3).toBe(0);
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

  it('recalculates optimal layout when connectable share changes and keeps fixed playback progress', () => {
    const modifiedRoofs: RoofAssumption[] = DEFAULT_ROOFS.map((roof) =>
      roof.id === 'A' ? { ...roof, connectableShare: 0.95 } : roof,
    );

    const opt = solveOptimalLayout(modifiedRoofs, 10, DEFAULT_PARAMS);
    expect(opt.assignment.primary).toBe('A');
    expect(opt.totalCapturedM3).toBeCloseTo(120, 6);

    const midStorm = evaluateComparison(modifiedRoofs, 10, 4, DEFAULT_PARAMS);
    expect(midStorm.baselinePlayback.totalRunoffM3).toBeCloseTo(
      midStorm.optimizedPlayback.totalRunoffM3,
      9,
    );
    expect(midStorm.optimizedPlayback.assignment).toEqual(midStorm.optimizedFinal.assignment);
  });
});
