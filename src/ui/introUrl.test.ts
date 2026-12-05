import { describe, expect, it } from 'vitest';
import { RAINFALL_DATASETS } from '../data/rainfall';
import {
  computePlanCosts,
  createDefaultSiteConfigs,
  searchMixedRetrofit,
  simulateNetwork,
} from '../model/network';
import { buildSimulatorDirectUrl, parseEntryRoute } from './introUrl';

describe('intro entry routing', () => {
  it('shows the cinematic intro by default on root URLs', () => {
    expect(parseEntryRoute({ search: '', hash: '' })).toEqual({
      skipIntro: false,
      cityId: 'oakville',
      initialMode: 'compare',
    });
  });

  it('supports direct links straight to the simulator for live demos', () => {
    expect(parseEntryRoute({ search: '?view=simulator', hash: '' })).toEqual({
      skipIntro: true,
      cityId: 'brampton',
      initialMode: 'compare',
    });
    expect(parseEntryRoute({ search: '?sim=1&city=oakville', hash: '' })).toEqual({
      skipIntro: true,
      cityId: 'oakville',
      initialMode: 'compare',
    });
    expect(parseEntryRoute({ search: '?skipIntro=1&mode=trace&city=oakville', hash: '' })).toEqual({
      skipIntro: true,
      cityId: 'oakville',
      initialMode: 'trace',
    });
    expect(parseEntryRoute({ search: '', hash: '#simulator' })).toEqual({
      skipIntro: true,
      cityId: 'brampton',
      initialMode: 'compare',
    });
  });

  it('builds a clean direct simulator URL', () => {
    expect(buildSimulatorDirectUrl({ pathname: '/', search: '' }, 'oakville')).toBe(
      '/?view=simulator&city=oakville',
    );
  });
});

describe('Oakville intro scenario physics', () => {
  it('demonstrates drain runoff, tank reuse drawdown, Storm 2 refill, and leaves the winning layout undiscovered', () => {
    const sites = createDefaultSiteConfigs('oakville');
    const ds = RAINFALL_DATASETS.two_storm_teaching;
    const introPlan = {
      controls: {
        A: 'cistern_20' as const,
        B: 'cistern_40' as const,
        C: 'none' as const,
        D: 'none' as const,
      },
      installRainGarden: false,
    };

    const sim = simulateNetwork(sites, introPlan, ds, false);
    const costs = computePlanCosts(introPlan);

    expect(costs.upfrontEstimateUsd).toBe(74000);
    expect(costs.upfrontEstimateUsd).toBeLessThanOrEqual(130000);
    expect(sim.waterBalanceErrorM3).toBeLessThan(1e-9);

    // Storm 1 fills Roof B, dry gap reuses 22 m3, Storm 2 refills freed space
    const s1B = sim.steps[0].sites.B;
    const dryB = sim.steps[1].sites.B;
    const s2B = sim.steps[2].sites.B;
    expect(s1B.capturedNowM3).toBeGreaterThan(20);
    expect(dryB.reusedNowM3).toBeCloseTo(22, 4);
    expect(dryB.freeCapacityM3).toBeGreaterThan(30);
    expect(s2B.capturedNowM3).toBeGreaterThan(20);

    // Uncaptured runoff continues flowing to Oakville's modeled drain
    expect(sim.totalSouthBasinM3).toBeGreaterThan(100);

    // Winning layout under $130k outperforms the intro's possible layout
    const best = searchMixedRetrofit(sites, ds, 130000, true, 'least_runoff', null);
    expect(best.winner).not.toBeNull();
    expect(best.winner!.totalOutletM3).toBeLessThan(sim.totalOutletM3);
  });
});
