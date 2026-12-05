export type RoofId = 'A' | 'B' | 'C' | 'D';
export type CityId = 'brampton' | 'oakville';

export interface RoofScenarioConfig {
  readonly id: RoofId;
  readonly objectId: number;
  readonly label: string;
  readonly areaM2: number;
  readonly defaultConnectableShare: number;
  readonly defaultDailyReuseM3: number;
  readonly schematicHeightM: number;
  readonly unknownsNote: string;
}

export interface CityScenarioConfig {
  readonly id: CityId;
  readonly name: string;
  readonly blockLabel: string;
  readonly sourceLabel: string;
  readonly sourceUrl: string;
  readonly terrainSourceLabel: string;
  readonly terrainSourceUrl: string;
  readonly roofs: readonly RoofScenarioConfig[];
}

export interface ScenarioDefaults {
  readonly rainfallMm: number;
  readonly minRainfallMm: number;
  readonly maxRainfallMm: number;
  readonly runoffCoefficient: number;
  readonly tankCapacityM3: number;
  readonly totalTanks: number;
  readonly dataSourceLabel: string;
  readonly dataSourceUrl: string;
}

export const SCENARIO_DEFAULTS: ScenarioDefaults = {
  rainfallMm: 10,
  minRainfallMm: 0,
  maxRainfallMm: 40,
  runoffCoefficient: 0.9,
  tankCapacityM3: 40,
  totalTanks: 3,
  dataSourceLabel: 'City of Brampton Building Footprints (ArcGIS)',
  dataSourceUrl:
    'https://services3.arcgis.com/rl7ACuZkiFsmDA2g/arcgis/rest/services/Building_Footprints/FeatureServer/0/query?where=OBJECTID%20IN%20%28174791%2C174764%2C174763%2C174771%29&outFields=OBJECTID&outSR=4326&returnZ=false&returnM=false&returnGeometry=true&f=pjson',
};

export const BRAMPTON_ROOFS: readonly RoofScenarioConfig[] = [
  {
    id: 'A',
    objectId: 174791,
    label: 'Roof A',
    areaM2: 18137,
    defaultConnectableShare: 0.2,
    defaultDailyReuseM3: 2.0,
    schematicHeightM: 9.5,
    unknownsNote: 'Unverified downspout split (20% assumed); private lot ownership.',
  },
  {
    id: 'B',
    objectId: 174764,
    label: 'Roof B',
    areaM2: 13340,
    defaultConnectableShare: 0.3,
    defaultDailyReuseM3: 6.0,
    schematicHeightM: 8.5,
    unknownsNote: 'Confirm indoor non-potable reuse demand (6,000 L/day assumed); check utility clearance.',
  },
  {
    id: 'C',
    objectId: 174763,
    label: 'Roof C',
    areaM2: 11897,
    defaultConnectableShare: 0.85,
    defaultDailyReuseM3: 0.0,
    schematicHeightM: 8.0,
    unknownsNote: 'Verify whether 85% of roof drains to south corridor; no indoor reuse assumed.',
  },
  {
    id: 'D',
    objectId: 174771,
    label: 'Roof D',
    areaM2: 9590,
    defaultConnectableShare: 0.75,
    defaultDailyReuseM3: 1.0,
    schematicHeightM: 7.5,
    unknownsNote: 'Check loading-bay setback and buried storm lateral before cistern siting.',
  },
];

export const OAKVILLE_ROOFS: readonly RoofScenarioConfig[] = [
  {
    id: 'A',
    objectId: 43938727,
    label: 'Roof A',
    areaM2: 8256,
    defaultConnectableShare: 0.25,
    defaultDailyReuseM3: 2.0,
    schematicHeightM: 8.5,
    unknownsNote: 'Speers Rd commercial roof; verify downspout split and private easement.',
  },
  {
    id: 'B',
    objectId: 450885292,
    label: 'Roof B',
    areaM2: 4032,
    defaultConnectableShare: 0.7,
    defaultDailyReuseM3: 5.5,
    schematicHeightM: 7.5,
    unknownsNote: 'Confirm indoor wash/process reuse (5,500 L/day assumed) and pad clearance.',
  },
  {
    id: 'C',
    objectId: 76949395,
    label: 'Roof C',
    areaM2: 3524,
    defaultConnectableShare: 0.85,
    defaultDailyReuseM3: 0.0,
    schematicHeightM: 7.0,
    unknownsNote: 'High roof connectivity (85% assumed); warehouse use with minimal reuse.',
  },
  {
    id: 'D',
    objectId: 43940556,
    label: 'Roof D',
    areaM2: 2518,
    defaultConnectableShare: 0.8,
    defaultDailyReuseM3: 1.0,
    schematicHeightM: 6.5,
    unknownsNote: 'Smaller commercial roof; verify storm lateral toward Cross Ave.',
  },
];

export const CITIES: Record<CityId, CityScenarioConfig> = {
  brampton: {
    id: 'brampton',
    name: 'Brampton',
    blockLabel: 'Williams Pkwy & Chrysler Dr',
    sourceLabel: 'City of Brampton ArcGIS (footprints, streets, catch basins, 1m contours)',
    sourceUrl: SCENARIO_DEFAULTS.dataSourceUrl,
    terrainSourceLabel: 'City of Brampton ArcGIS 1 m contour lines',
    terrainSourceUrl: 'https://services3.arcgis.com/rl7ACuZkiFsmDA2g/arcgis/rest/services/Contour_Lines/FeatureServer/0',
    roofs: BRAMPTON_ROOFS,
  },
  oakville: {
    id: 'oakville',
    name: 'Oakville',
    blockLabel: 'Speers Rd & Cross Ave',
    sourceLabel: 'OpenStreetMap / Overpass (Oakville commercial block footprints & streets)',
    sourceUrl: 'https://www.openstreetmap.org/#map=16/43.4500/-79.6830',
    terrainSourceLabel: 'Town of Oakville / Region of Halton contour lines',
    terrainSourceUrl: 'https://services5.arcgis.com/QJebCdoMf4PF8fJP/arcgis/rest/services/Contours/FeatureServer/0',
    roofs: OAKVILLE_ROOFS,
  },
};

export const SCENARIO_ROOFS: readonly RoofScenarioConfig[] = BRAMPTON_ROOFS;
