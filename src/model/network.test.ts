import { describe, expect, it } from 'vitest';
import { RAINFALL_DATASETS } from '../data/rainfall';
import { formatLitres, litresToCubicMetres } from '../data/volume';
import {
  createDefaultSiteConfigs,
  findRoofBReuseThreshold,
  optimizeMixedRetrofit,
  searchMixedRetrofit,
  simulateNetwork,
  tankAssignmentToPlan,
  type RetrofitPlan,
} from './network';

describe('persistent multi-storm drainage network', () => {
  it('reproduces the 124 m³ vs 144 m³ two-storm teaching moment with dry-gap reuse', () => {
    const sites = createDefaultSiteConfigs();
    const dataset = RAINFALL_DATASETS.two_storm_teaching;

    const simCD = simulateNetwork(
      sites,
      tankAssignmentToPlan({ primary: 'C', secondary: 'D' }),
      dataset,
      false,
    );
    expect(simCD.storm1CaptureM3).toBeCloseTo(120, 4);
    expect(simCD.dryGapReusedM3).toBeCloseTo(4, 4);
    expect(simCD.storm2CaptureM3).toBeCloseTo(4, 4);
    expect(simCD.totalCapturedOnceM3).toBeCloseTo(124, 4);
    expect(formatLitres(simCD.totalCapturedOnceM3)).toBe('124,000 L');
    expect(simCD.waterBalanceErrorM3).toBeLessThan(1e-9);

    const simCB = simulateNetwork(
      sites,
      tankAssignmentToPlan({ primary: 'C', secondary: 'B' }),
      dataset,
      false,
    );
    expect(simCB.storm1CaptureM3).toBeCloseTo(116.018, 3);
    expect(simCB.dryGapReusedM3).toBeCloseTo(24, 4);
    expect(simCB.storm2CaptureM3).toBeCloseTo(27.982, 3);
    expect(simCB.totalCapturedOnceM3).toBeCloseTo(144, 4);
    expect(formatLitres(simCB.totalCapturedOnceM3)).toBe('144,000 L');
    expect(simCB.waterBalanceErrorM3).toBeLessThan(1e-9);
    expect(simCB.steps[1].routes.some((route) => route.id === 'route-B-reuse' && route.volumeM3 === 24)).toBe(true);

    // Check free capacity right after the dry gap (before Storm 2)
    const afterGapCB = simCB.steps[1].sites;
    expect(afterGapCB.C.freeCapacityM3).toBeCloseTo(0, 6);
    expect(afterGapCB.B.freeCapacityM3).toBeCloseTo(27.982, 3);

    // Lowering Roof B reuse switches winner back to C×2 + D×1
    const threshold = findRoofBReuseThreshold(sites, dataset);
    expect(threshold.dWinMaxDailyM3).toBeCloseTo(1.0, 4);
    expect(threshold.bWinMinDailyM3).toBeCloseTo(1.5, 4);
  });

  it('routes cistern overflow into the rain garden and conserves mass at every step', () => {
    const sites = createDefaultSiteConfigs();
    // Place a small 20 m³ cistern at C (so 91.012 m³ connected inflow overflows by 71.012 m³) + Rain Garden G1
    const plan: RetrofitPlan = {
      controls: { A: 'none', B: 'none', C: 'cistern_20', D: 'none' },
      installRainGarden: true,
    };
    const sim = simulateNetwork(sites, plan, RAINFALL_DATASETS.planning_oct, true);

    expect(sim.totalCisternOverflowM3).toBeGreaterThan(50);
    expect(sim.steps[0].garden.routedInflowM3).toBeGreaterThan(70);
    expect(sim.totalInfiltratedM3).toBeGreaterThan(0);
    expect(sim.totalGardenOverflowM3).toBeGreaterThan(0);
    expect(sim.waterBalanceErrorM3).toBeLessThan(1e-9);
  });

  it('optimizes mixed retrofit plans under a budget and respects site exclusions', () => {
    const sites = createDefaultSiteConfigs();
    const optLowBudget = optimizeMixedRetrofit(
      sites,
      RAINFALL_DATASETS.planning_oct,
      80000,
      true,
    );
    expect(optLowBudget.feasibleCount).toBeGreaterThan(10);
    expect(optLowBudget.leastOutlet.upfrontEstimateUsd).toBeLessThanOrEqual(80000);
    expect(optLowBudget.mostReused.upfrontEstimateUsd).toBeLessThanOrEqual(80000);
    expect(optLowBudget.leastOutlet.waterBalanceErrorM3).toBeLessThan(1e-9);

    // Exclude C and check optimizer never assigns a cistern to C
    const excludedC = {
      ...sites,
      C: { ...sites.C, available: false },
    };
    const optNoC = optimizeMixedRetrofit(
      excludedC,
      RAINFALL_DATASETS.planning_oct,
      120000,
      true,
    );
    expect(optNoC.leastOutlet.plan.controls.C).toBe('none');
    expect(optNoC.mostReused.plan.controls.C).toBe('none');
  });

  it('searches each objective within budget and reports an infeasible runoff target', () => {
    const sites = createDefaultSiteConfigs();
    const onProgress: number[] = [];
    const leastRunoff = searchMixedRetrofit(sites, RAINFALL_DATASETS.planning_oct, 80000, true, 'least_runoff', null, (count) => onProgress.push(count));
    const mostReused = searchMixedRetrofit(sites, RAINFALL_DATASETS.planning_oct, 80000, true, 'most_reused', null);
    const costTarget = searchMixedRetrofit(sites, RAINFALL_DATASETS.planning_oct, 80000, true, 'cost_target', 1);
    const oldTargetRecommendation = searchMixedRetrofit(sites, RAINFALL_DATASETS.planning_oct, 80000, true, 'cost_target', 25);
    const litreTargetRecommendation = searchMixedRetrofit(sites, RAINFALL_DATASETS.planning_oct, 80000, true, 'cost_target', litresToCubicMetres(25000));
    const impossible = searchMixedRetrofit(sites, RAINFALL_DATASETS.planning_oct, 80000, true, 'cost_target', 100000);

    expect(leastRunoff.winner?.upfrontEstimateUsd).toBeLessThanOrEqual(80000);
    expect(mostReused.winner?.upfrontEstimateUsd).toBeLessThanOrEqual(80000);
    expect(costTarget.winner?.upfrontEstimateUsd).toBeLessThanOrEqual(80000);
    expect(costTarget.runoffReductionM3).toBeGreaterThanOrEqual(1);
    expect(litreTargetRecommendation).toEqual(oldTargetRecommendation);
    expect(impossible.winner).toBeNull();
    expect(impossible.runoffReductionM3).toBeNull();
    expect(impossible.maximumRunoffReductionM3).toBeLessThan(100000);
    expect(leastRunoff.testedCount).toBeGreaterThan(0);
    expect(onProgress.length).toBeGreaterThan(0);

    const excludedC = { ...sites, C: { ...sites.C, available: false } };
    const constrained = searchMixedRetrofit(excludedC, RAINFALL_DATASETS.planning_oct, 80000, true, 'least_runoff', null);
    expect(constrained.winner?.plan.controls.C).toBe('none');
  });

  it('uses modeled drainage labels for Oakville route evidence', () => {
    const sites = createDefaultSiteConfigs('oakville');
    const sim = simulateNetwork(
      sites,
      { controls: { A: 'none', B: 'none', C: 'none', D: 'none' }, installRainGarden: false },
      RAINFALL_DATASETS.planning_oct,
      true,
    );
    const labels = sim.steps.flatMap((step) => step.routes.map((route) => `${route.fromLabel} ${route.toLabel} ${route.evidenceLabel}`)).join(' ');
    expect(labels).toContain('Modeled drainage');
    expect(labels).not.toContain('CB-61879');
    expect(labels).not.toContain('CB-56838');
  });

  it('replays locked plans on the unseen blind validation period cleanly', () => {
    const sites = createDefaultSiteConfigs();
    const planningOpt = optimizeMixedRetrofit(
      sites,
      RAINFALL_DATASETS.planning_oct,
      130000,
      true,
    );
    const blindReplay = simulateNetwork(
      sites,
      planningOpt.leastOutlet.plan,
      RAINFALL_DATASETS.blind_nov,
      true,
    );
    expect(blindReplay.waterBalanceErrorM3).toBeLessThan(1e-9);
    expect(blindReplay.totalOutletM3).toBeLessThan(
      simulateNetwork(
        sites,
        { controls: { A: 'none', B: 'none', C: 'none', D: 'none' }, installRainGarden: false },
        RAINFALL_DATASETS.blind_nov,
        true,
      ).totalOutletM3,
    );
  });
});
