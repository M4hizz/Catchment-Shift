export type RoofId = 'A' | 'B' | 'C' | 'D';

export interface RoofScenarioConfig {
  readonly id: RoofId;
  readonly objectId: number;
  readonly label: string;
  readonly areaM2: number;
  readonly defaultConnectableShare: number;
  readonly schematicHeightM: number;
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

export const SCENARIO_ROOFS: readonly RoofScenarioConfig[] = [
  {
    id: 'A',
    objectId: 174791,
    label: 'Roof A',
    areaM2: 18137,
    defaultConnectableShare: 0.2,
    schematicHeightM: 9.5,
  },
  {
    id: 'B',
    objectId: 174764,
    label: 'Roof B',
    areaM2: 13340,
    defaultConnectableShare: 0.3,
    schematicHeightM: 8.5,
  },
  {
    id: 'C',
    objectId: 174763,
    label: 'Roof C',
    areaM2: 11897,
    defaultConnectableShare: 0.85,
    schematicHeightM: 8.0,
  },
  {
    id: 'D',
    objectId: 174771,
    label: 'Roof D',
    areaM2: 9590,
    defaultConnectableShare: 0.75,
    schematicHeightM: 7.5,
  },
];
