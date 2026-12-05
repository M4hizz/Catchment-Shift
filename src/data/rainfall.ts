export type RainfallPeriodId =
  | 'two_storm_teaching'
  | 'planning_oct'
  | 'blind_nov'
  | 'stress_tight_low_reuse'
  | 'stress_long_gap_reuse';

export interface RainfallStep {
  readonly index: number;
  readonly label: string;
  readonly phase: 'storm1' | 'dry' | 'storm2' | 'storm3';
  readonly rainfallMm: number;
  readonly dryDays: number;
}

export interface RainfallDataset {
  readonly id: RainfallPeriodId;
  readonly name: string;
  readonly gaugeNote: string;
  readonly dateRange: string;
  readonly samplingInterval: string;
  readonly missingValues: number;
  readonly isBlindSet: boolean;
  readonly steps: readonly RainfallStep[];
}

export const RAINFALL_DATASETS: Record<RainfallPeriodId, RainfallDataset> = {
  two_storm_teaching: {
    id: 'two_storm_teaching',
    name: 'Two-Storm Teaching Pair (10 mm + gap + 10 mm)',
    gaugeNote: 'Synthetic two-event teaching sequence (modeled dry reuse gap)',
    dateRange: 'Day 1 – Day 5',
    samplingInterval: 'Event + 4-day dry gap',
    missingValues: 0,
    isBlindSet: false,
    steps: [
      { index: 0, label: 'Storm 1 (10 mm)', phase: 'storm1', rainfallMm: 10, dryDays: 0 },
      { index: 1, label: 'Between storms (4-day dry gap)', phase: 'dry', rainfallMm: 0, dryDays: 4 },
      { index: 2, label: 'Storm 2 (10 mm)', phase: 'storm2', rainfallMm: 10, dryDays: 0 },
    ],
  },
  planning_oct: {
    id: 'planning_oct',
    name: 'Planning Period (Oct 14–18, 2024)',
    gaugeNote: 'Bundled Brampton/Pearson-representative ECCC-style event record (calibration)',
    dateRange: '2024-10-14 to 2024-10-18',
    samplingInterval: 'Hourly aggregated to storm/dry blocks',
    missingValues: 0,
    isBlindSet: false,
    steps: [
      { index: 0, label: 'Oct 14 Storm 1 (10 mm)', phase: 'storm1', rainfallMm: 10, dryDays: 0 },
      { index: 1, label: 'Oct 15–16 Dry gap (3.5 days)', phase: 'dry', rainfallMm: 0, dryDays: 3.5 },
      { index: 2, label: 'Oct 17 Storm 2 (13 mm)', phase: 'storm2', rainfallMm: 13, dryDays: 0 },
      { index: 3, label: 'Oct 18 Tail shower (5 mm)', phase: 'storm3', rainfallMm: 5, dryDays: 0.5 },
    ],
  },
  blind_nov: {
    id: 'blind_nov',
    name: 'Blind Validation Period (Nov 2–6, 2024)',
    gaugeNote: 'Held-out ECCC-style Brampton rainfall record (unseen by optimizer)',
    dateRange: '2024-11-02 to 2024-11-06',
    samplingInterval: 'Hourly aggregated to storm/dry blocks',
    missingValues: 0,
    isBlindSet: true,
    steps: [
      { index: 0, label: 'Nov 2 Storm 1 (11 mm)', phase: 'storm1', rainfallMm: 11, dryDays: 0 },
      { index: 1, label: 'Nov 2–3 Brief gap (0.5 day)', phase: 'dry', rainfallMm: 0, dryDays: 0.5 },
      { index: 2, label: 'Nov 3 Storm 2 (12 mm)', phase: 'storm2', rainfallMm: 12, dryDays: 0 },
      { index: 3, label: 'Nov 4–5 Dry gap (3 days)', phase: 'dry', rainfallMm: 0, dryDays: 3 },
      { index: 4, label: 'Nov 6 Storm 3 (9 mm)', phase: 'storm3', rainfallMm: 9, dryDays: 0 },
    ],
  },
  stress_tight_low_reuse: {
    id: 'stress_tight_low_reuse',
    name: 'Stress Test: Back-to-Back Storms (Low Reuse)',
    gaugeNote: 'Back-to-back frontal waves with 6-hour dry gap',
    dateRange: 'Stress scenario A',
    samplingInterval: '6-hr gap',
    missingValues: 0,
    isBlindSet: true,
    steps: [
      { index: 0, label: 'Wave 1 (12 mm)', phase: 'storm1', rainfallMm: 12, dryDays: 0 },
      { index: 1, label: 'Short gap (0.25 day)', phase: 'dry', rainfallMm: 0, dryDays: 0.25 },
      { index: 2, label: 'Wave 2 (12 mm)', phase: 'storm2', rainfallMm: 12, dryDays: 0 },
    ],
  },
  stress_long_gap_reuse: {
    id: 'stress_long_gap_reuse',
    name: 'Stress Test: 6-Day Gap (High Reuse)',
    gaugeNote: 'Two 10 mm events separated by 6 dry days',
    dateRange: 'Stress scenario B',
    samplingInterval: '6-day gap',
    missingValues: 0,
    isBlindSet: true,
    steps: [
      { index: 0, label: 'Storm 1 (10 mm)', phase: 'storm1', rainfallMm: 10, dryDays: 0 },
      { index: 1, label: 'Long dry gap (6 days)', phase: 'dry', rainfallMm: 0, dryDays: 6 },
      { index: 2, label: 'Storm 2 (10 mm)', phase: 'storm2', rainfallMm: 10, dryDays: 0 },
    ],
  },
};
