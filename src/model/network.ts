import type { RainfallDataset } from '../data/rainfall';
import { CITIES, type CityId, type RoofId } from '../data/scenario';
import { clampShare, type TankAssignment } from './catchment';

export type DrainagePointId = 'CB-61879' | 'OUTLET-NE';

export type ControlOptionId = 'none' | 'cistern_20' | 'cistern_40' | 'cistern_80';

export type EvidenceType = 'mapped_asset' | 'terrain_inferred' | 'assumed_connection';

export interface ControlSpec {
  readonly id: ControlOptionId;
  readonly label: string;
  readonly shortLabel: string;
  readonly capacityM3: number;
  readonly upfrontEstimateUsd: number;
  readonly annualOmEstimateUsd: number;
  readonly costBasis: string;
}

export interface GardenSpec {
  readonly footprintM2: number;
  readonly usableStorageM3: number;
  readonly stormInfiltrationM3: number;
  readonly dryInfiltrationM3PerDay: number;
  readonly upfrontEstimateUsd: number;
  readonly annualOmEstimateUsd: number;
  readonly costBasis: string;
}

export interface SiteConfig {
  readonly id: RoofId;
  readonly objectId: number;
  readonly areaM2: number;
  readonly runoffCoeff: number;
  readonly connectableShare: number;
  readonly dailyReuseM3: number;
  readonly available: boolean;
  readonly control: ControlOptionId;
  readonly outletTarget: DrainagePointId;
  readonly unknownsNote: string;
}

export interface RetrofitPlan {
  readonly controls: Record<RoofId, ControlOptionId>;
  readonly installRainGarden: boolean;
}

export interface RouteFlowRecord {
  readonly id: string;
  readonly fromLabel: string;
  readonly toLabel: string;
  readonly fromNodeId: string;
  readonly toNodeId: string;
  readonly kind: 'connected' | 'bypass' | 'overflow' | 'terrain_surface';
  readonly evidenceType: EvidenceType;
  readonly evidenceLabel: string;
  readonly volumeM3: number;
}

export interface StepSiteSnapshot {
  readonly generatedM3: number;
  readonly connectedM3: number;
  readonly bypassM3: number;
  readonly capturedNowM3: number;
  readonly reusedNowM3: number;
  readonly overflowNowM3: number;
  readonly endStoredM3: number;
  readonly freeCapacityM3: number;
  readonly capacityM3: number;
}

export interface StepGardenSnapshot {
  readonly installed: boolean;
  readonly directRainM3: number;
  readonly routedInflowM3: number;
  readonly infiltratedNowM3: number;
  readonly overflowNowM3: number;
  readonly endStoredM3: number;
  readonly capacityM3: number;
}

export interface SimulationStepResult {
  readonly stepIndex: number;
  readonly label: string;
  readonly phase: 'storm1' | 'dry' | 'storm2' | 'storm3';
  readonly rainfallMm: number;
  readonly dryDays: number;
  readonly sites: Record<RoofId, StepSiteSnapshot>;
  readonly pavedGeneratedM3: number;
  readonly pavedToGardenM3: number;
  readonly pavedBypassM3: number;
  readonly garden: StepGardenSnapshot;
  readonly southBasinVolumeM3: number;
  readonly northOutletVolumeM3: number;
  readonly cumulativeCapturedOnceM3: number;
  readonly cumulativeReusedM3: number;
  readonly cumulativeInfiltratedM3: number;
  readonly cumulativeOutletM3: number;
  readonly routes: readonly RouteFlowRecord[];
}

export interface SimulationSummary {
  readonly plan: RetrofitPlan;
  readonly upfrontEstimateUsd: number;
  readonly annualOmEstimateUsd: number;
  readonly steps: readonly SimulationStepResult[];
  readonly totalGeneratedM3: number;
  readonly totalCapturedOnceM3: number;
  readonly totalReusedM3: number;
  readonly totalInfiltratedM3: number;
  readonly totalOutletM3: number;
  readonly totalSouthBasinM3: number;
  readonly totalCisternOverflowM3: number;
  readonly totalGardenOverflowM3: number;
  readonly totalBypassM3: number;
  readonly endCisternStoredM3: number;
  readonly endGardenStoredM3: number;
  readonly waterBalanceErrorM3: number;
  readonly storm1CaptureM3: number;
  readonly dryGapReusedM3: number;
  readonly storm2CaptureM3: number;
}

export interface MixedOptimizationResult {
  readonly budgetUsd: number;
  readonly feasibleCount: number;
  readonly leastOutlet: SimulationSummary;
  readonly mostReused: SimulationSummary;
  readonly sameWinner: boolean;
  readonly outletTradeoffM3: number;
  readonly reuseTradeoffM3: number;
  readonly costDifferenceUsd: number;
}

export type PlanSearchGoal = 'least_runoff' | 'most_reused' | 'cost_target';

export interface PlanSearchResult {
  readonly goal: PlanSearchGoal;
  readonly winner: SimulationSummary | null;
  readonly testedCount: number;
  readonly baselineOutletM3: number;
  readonly runoffReductionM3: number | null;
  readonly maximumRunoffReductionM3: number;
  readonly targetM3: number | null;
}

export const CONTROL_CATALOG: Record<ControlOptionId, ControlSpec> = {
  none: {
    id: 'none',
    label: 'No cistern',
    shortLabel: 'None',
    capacityM3: 0,
    upfrontEstimateUsd: 0,
    annualOmEstimateUsd: 0,
    costBasis: 'Baseline unretrofitted roof',
  },
  cistern_20: {
    id: 'cistern_20',
    label: '20,000 L capacity cistern',
    shortLabel: '20,000 L tank',
    capacityM3: 20,
    upfrontEstimateUsd: 28000,
    annualOmEstimateUsd: 650,
    costBasis: 'Prototype estimate (STEP RWH / TRCA lifecycle pattern)',
  },
  cistern_40: {
    id: 'cistern_40',
    label: '40,000 L capacity cistern',
    shortLabel: '40,000 L tank',
    capacityM3: 40,
    upfrontEstimateUsd: 46000,
    annualOmEstimateUsd: 850,
    costBasis: 'Prototype estimate (STEP RWH / TRCA lifecycle pattern)',
  },
  cistern_80: {
    id: 'cistern_80',
    label: '80,000 L capacity cistern system',
    shortLabel: '80,000 L tank',
    capacityM3: 80,
    upfrontEstimateUsd: 84000,
    annualOmEstimateUsd: 1400,
    costBasis: 'Prototype estimate (dual 40 m³ modular vault + pump)',
  },
};

export const RAIN_GARDEN_SPEC: GardenSpec = {
  footprintM2: 180,
  usableStorageM3: 27,
  stormInfiltrationM3: 3,
  dryInfiltrationM3PerDay: 9,
  upfrontEstimateUsd: 32000,
  annualOmEstimateUsd: 1100,
  costBasis: 'Prototype estimate (180 m² bioretention cell, TRCA-style O&M)',
};

export const PAVED_COURTYARD = {
  id: 'P1',
  label: 'Paved Lot P1',
  areaM2: 6400,
  runoffCoeff: 0.85,
  connectedShareWhenGarden: 0.75,
} as const;

export const DEFAULT_DAILY_REUSE_M3: Record<RoofId, number> = {
  A: 2.0, // 8 m³ over 4-day dry gap
  B: 6.0, // 24 m³ over 4-day dry gap -> produces 144 m³ in 2-storm teaching example
  C: 0.0, // 0 m³ (warehouse storage / minimal indoor non-potable demand)
  D: 1.0, // 4 m³ over 4-day dry gap -> produces 124 m³ in 2-storm teaching example
};

export const SITE_UNKNOWNS_NOTES: Record<RoofId, string> = {
  A: 'Unverified downspout split (20% assumed); private lot ownership.',
  B: 'Confirm indoor non-potable reuse demand (6,000 L/day assumed); check utility clearance.',
  C: 'Verify whether 85% of roof drains to south corridor; no indoor reuse assumed.',
  D: 'Check loading-bay setback and buried storm lateral before cistern siting.',
};

export function createDefaultSiteConfigs(cityId: CityId = 'brampton'): Record<RoofId, SiteConfig> {
  const configs = {} as Record<RoofId, SiteConfig>;
  for (const r of CITIES[cityId].roofs) {
    configs[r.id] = {
      id: r.id,
      objectId: r.objectId,
      areaM2: r.areaM2,
      runoffCoeff: 0.9,
      connectableShare: r.defaultConnectableShare,
      dailyReuseM3: r.defaultDailyReuseM3,
      available: true,
      control: 'none',
      outletTarget: r.id === 'A' ? 'OUTLET-NE' : 'CB-61879',
      unknownsNote: r.unknownsNote,
    };
  }
  return configs;
}

export function tankAssignmentToPlan(assignment: TankAssignment): RetrofitPlan {
  return {
    controls: {
      A: assignment.primary === 'A' ? 'cistern_80' : assignment.secondary === 'A' ? 'cistern_40' : 'none',
      B: assignment.primary === 'B' ? 'cistern_80' : assignment.secondary === 'B' ? 'cistern_40' : 'none',
      C: assignment.primary === 'C' ? 'cistern_80' : assignment.secondary === 'C' ? 'cistern_40' : 'none',
      D: assignment.primary === 'D' ? 'cistern_80' : assignment.secondary === 'D' ? 'cistern_40' : 'none',
    },
    installRainGarden: false,
  };
}

export function computePlanCosts(plan: RetrofitPlan): {
  readonly upfrontEstimateUsd: number;
  readonly annualOmEstimateUsd: number;
} {
  let upfront = plan.installRainGarden ? RAIN_GARDEN_SPEC.upfrontEstimateUsd : 0;
  let annual = plan.installRainGarden ? RAIN_GARDEN_SPEC.annualOmEstimateUsd : 0;
  for (const roofId of ['A', 'B', 'C', 'D'] as const) {
    const spec = CONTROL_CATALOG[plan.controls[roofId]];
    upfront += spec.upfrontEstimateUsd;
    annual += spec.annualOmEstimateUsd;
  }
  return { upfrontEstimateUsd: upfront, annualOmEstimateUsd: annual };
}

export function simulateNetwork(
  sites: Record<RoofId, SiteConfig>,
  plan: RetrofitPlan,
  dataset: RainfallDataset,
  gardenAvailable = true,
): SimulationSummary {
  const { upfrontEstimateUsd, annualOmEstimateUsd } = computePlanCosts(plan);
  const gardenInstalled = plan.installRainGarden && gardenAvailable;
  const isBrampton = sites.A.objectId === 174791;
  const southDrainLabel = isBrampton ? 'CB-61879' : 'Modeled drainage';
  const northDrainLabel = isBrampton ? 'Outlet O-NE (CB-56838)' : 'Modeled outlet';

  const cisternStored: Record<RoofId, number> = { A: 0, B: 0, C: 0, D: 0 };
  let gardenStored = 0;

  let totalGeneratedM3 = 0;
  let totalReusedM3 = 0;
  let totalInfiltratedM3 = 0;
  let totalOutletM3 = 0;
  let totalSouthBasinM3 = 0;
  let totalCisternOverflowM3 = 0;
  let totalGardenOverflowM3 = 0;
  let totalBypassM3 = 0;

  let storm1CaptureM3 = 0;
  let dryGapReusedM3 = 0;
  let storm2CaptureM3 = 0;

  const steps: SimulationStepResult[] = [];

  for (const step of dataset.steps) {
    const stepRainM = Math.max(0, step.rainfallMm) / 1000;
    const stepSites = {} as Record<RoofId, StepSiteSnapshot>;
    const routes: RouteFlowRecord[] = [];

    let stepSouthOverflowFromCD = 0;
    let stepSouthBypassOrNoGarden = 0;
    let stepNorthVolume = 0;

    for (const roofId of ['A', 'B', 'C', 'D'] as const) {
      const site = sites[roofId];
      const ctrlId = site.available ? plan.controls[roofId] : 'none';
      const ctrl = CONTROL_CATALOG[ctrlId];
      const capacity = ctrl.capacityM3;

      const generated = site.areaM2 * stepRainM * site.runoffCoeff;
      totalGeneratedM3 += generated;

      const share = clampShare(site.connectableShare);
      const hasControl = capacity > 0;
      const connected = hasControl ? generated * share : 0;
      const bypass = generated - connected;

      // Storm capture into cistern
      const headroom = Math.max(0, capacity - cisternStored[roofId]);
      const capturedNow = Math.min(connected, headroom);
      const overflowNow = connected - capturedNow;
      cisternStored[roofId] += capturedNow;

      // Dry-gap non-potable reuse drawdown
      const dryDemand = step.dryDays > 0 ? Math.max(0, site.dailyReuseM3) * step.dryDays : 0;
      const reusedNow = capacity > 0 ? Math.min(cisternStored[roofId], dryDemand) : 0;
      cisternStored[roofId] -= reusedNow;

      totalReusedM3 += reusedNow;
      totalCisternOverflowM3 += overflowNow;
      totalBypassM3 += bypass;

      if (step.phase === 'storm1') storm1CaptureM3 += capturedNow;
      if (step.phase === 'dry') dryGapReusedM3 += reusedNow;
      if (step.phase === 'storm2') storm2CaptureM3 += capturedNow;

      stepSites[roofId] = {
        generatedM3: generated,
        connectedM3: connected,
        bypassM3: bypass,
        capturedNowM3: capturedNow,
        reusedNowM3: reusedNow,
        overflowNowM3: overflowNow,
        endStoredM3: cisternStored[roofId],
        freeCapacityM3: Math.max(0, capacity - cisternStored[roofId]),
        capacityM3: capacity,
      };

      if (reusedNow > 0.05) {
        routes.push({
          id: `route-${roofId}-reuse`,
          fromLabel: `Cistern ${roofId}`,
          toLabel: `Reuse demand at Roof ${roofId}`,
          fromNodeId: `cistern-${roofId}`,
          toNodeId: `reuse-${roofId}`,
          kind: 'connected',
          evidenceType: 'assumed_connection',
          evidenceLabel: 'Modeled non-potable reuse during the dry gap',
          volumeM3: reusedNow,
        });
      }

      // Route classification & evidence
      if (hasControl) {
        routes.push({
          id: `route-${roofId}-connected`,
          fromLabel: `Roof ${roofId}`,
          toLabel: `${ctrl.shortLabel} at ${roofId}`,
          fromNodeId: roofId,
          toNodeId: `cistern-${roofId}`,
          kind: 'connected',
          evidenceType: 'assumed_connection',
          evidenceLabel: `Assumed downspout (${Math.round(share * 100)}% connected)`,
          volumeM3: connected,
        });
      }

      const targetBasin = site.outletTarget;
      const routesViaGarden = gardenInstalled && (roofId === 'C' || roofId === 'D');

      if (overflowNow > 0) {
        if (routesViaGarden) {
          stepSouthOverflowFromCD += overflowNow;
          routes.push({
            id: `route-${roofId}-ovf-garden`,
            fromLabel: `Cistern ${roofId} overflow`,
            toLabel: 'Rain Garden G1',
            fromNodeId: roofId,
            toNodeId: 'G1',
            kind: 'overflow',
            evidenceType: 'assumed_connection',
            evidenceLabel: 'Assumed overflow route to rain garden',
            volumeM3: overflowNow,
          });
        } else if (targetBasin === 'CB-61879') {
          stepSouthBypassOrNoGarden += overflowNow;
          routes.push({
            id: `route-${roofId}-ovf-cb`,
            fromLabel: `Cistern ${roofId} overflow`,
            toLabel: southDrainLabel,
            fromNodeId: roofId,
            toNodeId: 'CB-61879',
            kind: 'overflow',
            evidenceType: 'terrain_inferred',
            evidenceLabel: isBrampton ? 'Terrain-inferred overflow path to mapped catch basin CB-61879' : 'Modeled drainage path for overflow',
            volumeM3: overflowNow,
          });
        } else {
          stepNorthVolume += overflowNow;
          routes.push({
            id: `route-${roofId}-ovf-out`,
            fromLabel: `Cistern ${roofId} overflow`,
            toLabel: northDrainLabel,
            fromNodeId: roofId,
            toNodeId: 'OUTLET-NE',
            kind: 'overflow',
            evidenceType: 'terrain_inferred',
            evidenceLabel: isBrampton ? 'Terrain-inferred overflow path to modeled outlet' : 'Modeled outlet path for overflow',
            volumeM3: overflowNow,
          });
        }
      }

      if (bypass > 0 || !hasControl) {
        if (targetBasin === 'CB-61879') {
          stepSouthBypassOrNoGarden += bypass;
          routes.push({
            id: `route-${roofId}-byp`,
            fromLabel: `Roof ${roofId} bypass`,
            toLabel: southDrainLabel,
            fromNodeId: roofId,
            toNodeId: 'CB-61879',
            kind: 'bypass',
            evidenceType: hasControl ? 'assumed_connection' : 'terrain_inferred',
            evidenceLabel: hasControl
              ? 'Unconnected roof bypass (assumed split)'
              : isBrampton ? 'Uncontrolled roof runoff (terrain slope toward CB-61879)' : 'Uncontrolled roof runoff (modeled drainage direction)',
            volumeM3: bypass,
          });
        } else {
          stepNorthVolume += bypass;
          routes.push({
            id: `route-${roofId}-byp`,
            fromLabel: `Roof ${roofId} bypass`,
            toLabel: northDrainLabel,
            fromNodeId: roofId,
            toNodeId: 'OUTLET-NE',
            kind: 'bypass',
            evidenceType: hasControl ? 'assumed_connection' : 'terrain_inferred',
            evidenceLabel: hasControl
              ? 'Unconnected roof bypass (assumed split)'
              : isBrampton ? 'Uncontrolled roof runoff (terrain slope toward CB-56838 / O-NE)' : 'Uncontrolled roof runoff (modeled outlet direction)',
            volumeM3: bypass,
          });
        }
      }
    }

    // Paved lot P1 (6,400 m² includes the 180 m² garden footprint so total block area is invariant)
    const gardenArea = gardenInstalled ? RAIN_GARDEN_SPEC.footprintM2 : 0;
    const netPavedArea = PAVED_COURTYARD.areaM2 - gardenArea;
    const pavedGenerated = netPavedArea * stepRainM * PAVED_COURTYARD.runoffCoeff;
    const gardenDirectRain = gardenArea * stepRainM;
    totalGeneratedM3 += pavedGenerated + gardenDirectRain;

    const pavedToGarden = gardenInstalled
      ? pavedGenerated * PAVED_COURTYARD.connectedShareWhenGarden
      : 0;
    const pavedBypass = pavedGenerated - pavedToGarden;
    totalBypassM3 += pavedBypass;
    stepSouthBypassOrNoGarden += pavedBypass;

    if (gardenInstalled) {
      routes.push({
        id: 'route-p1-garden',
        fromLabel: 'Paved Lot P1',
        toLabel: 'Rain Garden G1',
        fromNodeId: 'P1',
        toNodeId: 'G1',
        kind: 'terrain_surface',
        evidenceType: 'terrain_inferred',
        evidenceLabel: isBrampton ? 'Terrain-inferred sheet flow from lot into Rain Garden G1' : 'Modeled sheet flow from lot into Rain Garden G1',
        volumeM3: pavedToGarden,
      });
    }
    routes.push({
      id: 'route-p1-cb',
      fromLabel: 'Paved Lot P1',
      toLabel: southDrainLabel,
      fromNodeId: 'P1',
      toNodeId: 'CB-61879',
      kind: 'terrain_surface',
      evidenceType: 'terrain_inferred',
      evidenceLabel: isBrampton ? 'Terrain-inferred surface flow along 208→206.3 m slope' : 'Modeled surface flow toward drainage',
      volumeM3: pavedBypass,
    });

    // Rain Garden G1 storage, infiltration, and overflow
    let gardenInfiltratedNow = 0;
    let gardenOverflowNow = 0;
    const gardenRoutedInflow = pavedToGarden + stepSouthOverflowFromCD;

    if (gardenInstalled) {
      const totalGardenWater = gardenStored + gardenDirectRain + gardenRoutedInflow;
      const infilLimit =
        (step.rainfallMm > 0 ? RAIN_GARDEN_SPEC.stormInfiltrationM3 : 0) +
        (step.dryDays > 0 ? RAIN_GARDEN_SPEC.dryInfiltrationM3PerDay * step.dryDays : 0);

      gardenInfiltratedNow = Math.min(totalGardenWater, infilLimit);
      const afterInfil = totalGardenWater - gardenInfiltratedNow;
      gardenStored = Math.min(RAIN_GARDEN_SPEC.usableStorageM3, afterInfil);
      gardenOverflowNow = afterInfil - gardenStored;

      totalInfiltratedM3 += gardenInfiltratedNow;
      totalGardenOverflowM3 += gardenOverflowNow;
      stepSouthBypassOrNoGarden += gardenOverflowNow;

      routes.push({
        id: 'route-g1-cb',
        fromLabel: 'Rain Garden G1 overflow',
        toLabel: southDrainLabel,
        fromNodeId: 'G1',
        toNodeId: 'CB-61879',
        kind: 'overflow',
        evidenceType: isBrampton ? 'mapped_asset' : 'terrain_inferred',
        evidenceLabel: isBrampton ? 'Overflow to mapped Brampton Catch Basin CB-61879' : 'Overflow to modeled drainage',
        volumeM3: gardenOverflowNow,
      });
    }

    const southBasinStepVol = stepSouthBypassOrNoGarden;
    const northOutletStepVol = stepNorthVolume + southBasinStepVol;
    totalSouthBasinM3 += southBasinStepVol;
    totalOutletM3 += northOutletStepVol;

    routes.push({
      id: 'route-cb-outlet',
      fromLabel: isBrampton ? 'CB-61879 corridor' : 'Modeled drainage corridor',
      toLabel: northDrainLabel,
      fromNodeId: 'CB-61879',
      toNodeId: 'OUTLET-NE',
      kind: 'terrain_surface',
      evidenceType: isBrampton ? 'mapped_asset' : 'terrain_inferred',
      evidenceLabel: isBrampton ? 'Mapped catch basin corridor (206.3 m → 202.1 m)' : 'Modeled drainage path; elevation data unavailable',
      volumeM3: southBasinStepVol,
    });

    const currentStoredAll =
      cisternStored.A + cisternStored.B + cisternStored.C + cisternStored.D + gardenStored;

    steps.push({
      stepIndex: step.index,
      label: step.label,
      phase: step.phase,
      rainfallMm: step.rainfallMm,
      dryDays: step.dryDays,
      sites: stepSites,
      pavedGeneratedM3: pavedGenerated,
      pavedToGardenM3: pavedToGarden,
      pavedBypassM3: pavedBypass,
      garden: {
        installed: gardenInstalled,
        directRainM3: gardenDirectRain,
        routedInflowM3: gardenRoutedInflow,
        infiltratedNowM3: gardenInfiltratedNow,
        overflowNowM3: gardenOverflowNow,
        endStoredM3: gardenStored,
        capacityM3: gardenInstalled ? RAIN_GARDEN_SPEC.usableStorageM3 : 0,
      },
      southBasinVolumeM3: southBasinStepVol,
      northOutletVolumeM3: northOutletStepVol,
      cumulativeCapturedOnceM3: totalReusedM3 + totalInfiltratedM3 + currentStoredAll,
      cumulativeReusedM3: totalReusedM3,
      cumulativeInfiltratedM3: totalInfiltratedM3,
      cumulativeOutletM3: totalOutletM3,
      routes,
    });
  }

  const endCisternStoredM3 =
    cisternStored.A + cisternStored.B + cisternStored.C + cisternStored.D;
  const endGardenStoredM3 = gardenStored;
  const totalCapturedOnceM3 =
    totalReusedM3 + totalInfiltratedM3 + endCisternStoredM3 + endGardenStoredM3;

  const accountedM3 = totalOutletM3 + totalCapturedOnceM3;
  const waterBalanceErrorM3 = Math.abs(totalGeneratedM3 - accountedM3);

  return {
    plan,
    upfrontEstimateUsd,
    annualOmEstimateUsd,
    steps,
    totalGeneratedM3,
    totalCapturedOnceM3,
    totalReusedM3,
    totalInfiltratedM3,
    totalOutletM3,
    totalSouthBasinM3,
    totalCisternOverflowM3,
    totalGardenOverflowM3,
    totalBypassM3,
    endCisternStoredM3,
    endGardenStoredM3,
    waterBalanceErrorM3,
    storm1CaptureM3,
    dryGapReusedM3,
    storm2CaptureM3,
  };
}

export function formatPlanLabel(plan: RetrofitPlan): string {
  const parts: string[] = [];
  for (const id of ['A', 'B', 'C', 'D'] as const) {
    const c = plan.controls[id];
    if (c !== 'none') {
      parts.push(`${id}:${CONTROL_CATALOG[c].shortLabel}`);
    }
  }
  if (plan.installRainGarden) parts.push('G1:Garden');
  return parts.length > 0 ? parts.join(' + ') : 'No retrofit';
}

export function isSameRetrofitPlan(a: RetrofitPlan, b: RetrofitPlan): boolean {
  return (
    a.installRainGarden === b.installRainGarden &&
    a.controls.A === b.controls.A &&
    a.controls.B === b.controls.B &&
    a.controls.C === b.controls.C &&
    a.controls.D === b.controls.D
  );
}

/**
 * Evaluates all feasible mixed cistern + rain-garden combinations within `budgetUsd`,
 * returning both the least-runoff-to-outlet plan and most-water-reused plan.
 */
export function optimizeMixedRetrofit(
  sites: Record<RoofId, SiteConfig>,
  dataset: RainfallDataset,
  budgetUsd: number,
  gardenAvailable = true,
): MixedOptimizationResult {
  const optionsFor = (id: RoofId): ControlOptionId[] =>
    sites[id].available ? ['none', 'cistern_20', 'cistern_40', 'cistern_80'] : ['none'];

  const gardenOptions = gardenAvailable ? [false, true] : [false];
  const feasible: SimulationSummary[] = [];

  for (const a of optionsFor('A')) {
    for (const b of optionsFor('B')) {
      for (const c of optionsFor('C')) {
        for (const d of optionsFor('D')) {
          for (const g of gardenOptions) {
            const plan: RetrofitPlan = {
              controls: { A: a, B: b, C: c, D: d },
              installRainGarden: g,
            };
            const costs = computePlanCosts(plan);
            if (costs.upfrontEstimateUsd <= budgetUsd + 1e-6) {
              feasible.push(simulateNetwork(sites, plan, dataset, gardenAvailable));
            }
          }
        }
      }
    }
  }

  // Least runoff reaching the selected outlet (tie-break: lower cost, higher reuse)
  const sortedByOutlet = [...feasible].sort((p, q) => {
    const outDiff = p.totalOutletM3 - q.totalOutletM3;
    if (Math.abs(outDiff) > 1e-4) return outDiff;
    const costDiff = p.upfrontEstimateUsd - q.upfrontEstimateUsd;
    if (costDiff !== 0) return costDiff;
    return q.totalReusedM3 - p.totalReusedM3;
  });

  // Most water reused (tie-break: lower outlet volume, lower cost)
  const sortedByReuse = [...feasible].sort((p, q) => {
    const reuseDiff = q.totalReusedM3 - p.totalReusedM3;
    if (Math.abs(reuseDiff) > 1e-4) return reuseDiff;
    const outDiff = p.totalOutletM3 - q.totalOutletM3;
    if (Math.abs(outDiff) > 1e-4) return outDiff;
    return p.upfrontEstimateUsd - q.upfrontEstimateUsd;
  });

  const leastOutlet = sortedByOutlet[0];
  const mostReused = sortedByReuse[0];
  const sameWinner = isSameRetrofitPlan(leastOutlet.plan, mostReused.plan);

  return {
    budgetUsd,
    feasibleCount: feasible.length,
    leastOutlet,
    mostReused,
    sameWinner,
    outletTradeoffM3: mostReused.totalOutletM3 - leastOutlet.totalOutletM3,
    reuseTradeoffM3: mostReused.totalReusedM3 - leastOutlet.totalReusedM3,
    costDifferenceUsd: mostReused.upfrontEstimateUsd - leastOutlet.upfrontEstimateUsd,
  };
}

export function searchMixedRetrofit(
  sites: Record<RoofId, SiteConfig>,
  dataset: RainfallDataset,
  budgetUsd: number,
  gardenAvailable: boolean,
  goal: PlanSearchGoal,
  targetM3: number | null,
  onProgress?: (testedCount: number) => void,
): PlanSearchResult {
  const noRetrofit: RetrofitPlan = {
    controls: { A: 'none', B: 'none', C: 'none', D: 'none' },
    installRainGarden: false,
  };
  const baselineOutletM3 = simulateNetwork(sites, noRetrofit, dataset, gardenAvailable).totalOutletM3;
  const optionsFor = (id: RoofId): ControlOptionId[] =>
    sites[id].available ? ['none', 'cistern_20', 'cistern_40', 'cistern_80'] : ['none'];
  const candidates: SimulationSummary[] = [];
  let testedCount = 0;

  for (const a of optionsFor('A')) {
    for (const b of optionsFor('B')) {
      for (const c of optionsFor('C')) {
        for (const d of optionsFor('D')) {
          for (const installRainGarden of gardenAvailable ? [false, true] : [false]) {
            const plan: RetrofitPlan = { controls: { A: a, B: b, C: c, D: d }, installRainGarden };
            if (computePlanCosts(plan).upfrontEstimateUsd > budgetUsd + 1e-6) continue;
            candidates.push(simulateNetwork(sites, plan, dataset, gardenAvailable));
            testedCount += 1;
            if (testedCount % 16 === 0) onProgress?.(testedCount);
          }
        }
      }
    }
  }

  let eligible = candidates;
  if (goal === 'cost_target') {
    eligible = candidates.filter((candidate) => baselineOutletM3 - candidate.totalOutletM3 >= (targetM3 ?? Infinity) - 1e-6);
  }
  const winner = [...eligible].sort((a, b) => {
    if (goal === 'most_reused') {
      return b.totalReusedM3 - a.totalReusedM3 || a.totalOutletM3 - b.totalOutletM3 || a.upfrontEstimateUsd - b.upfrontEstimateUsd;
    }
    if (goal === 'cost_target') {
      return a.upfrontEstimateUsd - b.upfrontEstimateUsd || a.totalOutletM3 - b.totalOutletM3 || b.totalReusedM3 - a.totalReusedM3;
    }
    return a.totalOutletM3 - b.totalOutletM3 || b.totalReusedM3 - a.totalReusedM3 || a.upfrontEstimateUsd - b.upfrontEstimateUsd;
  })[0] ?? null;
  const maximumRunoffReductionM3 = candidates.length > 0
    ? baselineOutletM3 - Math.min(...candidates.map((candidate) => candidate.totalOutletM3))
    : 0;

  onProgress?.(testedCount);
  return {
    goal,
    winner,
    testedCount,
    baselineOutletM3,
    runoffReductionM3: winner ? baselineOutletM3 - winner.totalOutletM3 : null,
    maximumRunoffReductionM3,
    targetM3: goal === 'cost_target' ? targetM3 : null,
  };
}

/**
 * Finds the Roof B daily reuse threshold (0..10 m³/day in 0.5 m³/day steps) where
 * `C×2 + B×1` beats `C×2 + D×1` over the given two-storm dataset.
 */
export function findRoofBReuseThreshold(
  sites: Record<RoofId, SiteConfig>,
  dataset: RainfallDataset,
): {
  readonly thresholdDailyM3: number | null;
  readonly dWinMaxDailyM3: number;
  readonly bWinMinDailyM3: number;
} {
  const planCD = tankAssignmentToPlan({ primary: 'C', secondary: 'D' });
  const planCB = tankAssignmentToPlan({ primary: 'C', secondary: 'B' });

  let lastCDWin: number | null = null;
  let firstCBWin: number | null = null;

  for (let half = 0; half <= 20; half++) {
    const daily = half * 0.5;
    const tweaked: Record<RoofId, SiteConfig> = {
      ...sites,
      B: { ...sites.B, dailyReuseM3: daily },
    };
    const resCD = simulateNetwork(tweaked, planCD, dataset, false);
    const resCB = simulateNetwork(tweaked, planCB, dataset, false);

    if (resCB.totalCapturedOnceM3 > resCD.totalCapturedOnceM3 + 1e-4) {
      if (firstCBWin === null) firstCBWin = daily;
    } else {
      lastCDWin = daily;
    }
  }

  if (lastCDWin === null || firstCBWin === null) {
    return { thresholdDailyM3: null, dWinMaxDailyM3: 0, bWinMinDailyM3: 0 };
  }
  return {
    thresholdDailyM3: firstCBWin,
    dWinMaxDailyM3: lastCDWin,
    bWinMinDailyM3: firstCBWin,
  };
}
