import bundledContext from './context.json';
import bundledFootprints from './footprints.json';
import bundledOakville from './oakville.json';
import { CITIES, type CityId, type RoofId, type RoofScenarioConfig } from './scenario';

export type Point2D = readonly [number, number];
export type Ring2D = readonly Point2D[];

export interface BundledFeature {
  readonly objectId: number;
  readonly rings: readonly (readonly (readonly number[])[])[];
}

export interface BundledFootprintsPayload {
  readonly sourceUrl?: string;
  readonly spatialReference?: { readonly wkid?: number };
  readonly features: readonly BundledFeature[];
}

export interface BundledContextPayload {
  readonly buildings: readonly {
    readonly objectId: number;
    readonly rings: readonly (readonly (readonly number[])[])[];
  }[];
  readonly streets: readonly {
    readonly objectId: number;
    readonly name: string;
    readonly paths: readonly (readonly (readonly number[])[])[];
  }[];
  readonly catchBasins?: readonly {
    readonly objectId: number;
    readonly assetId: number;
    readonly descr: string;
    readonly elevationM: number;
    readonly lon: number;
    readonly lat: number;
  }[];
  readonly contours?: readonly {
    readonly objectId: number;
    readonly elevationM: number;
    readonly paths: readonly (readonly (readonly number[])[])[];
  }[];
}

export interface ProjectedFootprint {
  readonly roofId: RoofId;
  readonly objectId: number;
  readonly ringsMeters: readonly Ring2D[];
  readonly centroidMeters: Point2D;
  readonly schematicHeightM: number;
  readonly boundsMeters: {
    readonly minX: number;
    readonly minY: number;
    readonly maxX: number;
    readonly maxY: number;
  };
}

export interface ProjectedContextBuilding {
  readonly objectId: number;
  readonly ringsMeters: readonly Ring2D[];
  readonly schematicHeightM: number;
}

export interface ProjectedContextStreet {
  readonly objectId: number;
  readonly name: string;
  readonly pathsMeters: readonly Ring2D[];
}

export interface ProjectedCatchBasin {
  readonly objectId: number;
  readonly assetId: number;
  readonly descr: string;
  readonly elevationM: number;
  readonly positionMeters: Point2D;
}

export interface ProjectedContour {
  readonly objectId: number;
  readonly elevationM: number;
  readonly pathsMeters: readonly Ring2D[];
}

export interface BlockDrainageGeometry {
  readonly pavedLotRingMeters: Ring2D;
  readonly pavedLotCenterMeters: Point2D;
  readonly gardenZoneRingMeters: Ring2D;
  readonly gardenZoneCenterMeters: Point2D;
  readonly southBasinCenterMeters: Point2D;
  readonly southBasinElevM: number | null;
  readonly northOutletCenterMeters: Point2D;
  readonly northOutletElevM: number | null;
  readonly southBasinLabel: string;
  readonly northOutletLabel: string;
}

export interface FootprintGeometryDataset {
  readonly mode: 'real' | 'schematic';
  readonly viewLabel: string;
  readonly footprints: Record<RoofId, ProjectedFootprint>;
  readonly contextBuildings: readonly ProjectedContextBuilding[];
  readonly contextStreets: readonly ProjectedContextStreet[];
  readonly contextCatchBasins: readonly ProjectedCatchBasin[];
  readonly contextContours: readonly ProjectedContour[];
  readonly blockDrainage: BlockDrainageGeometry;
  readonly boundsMeters: {
    readonly minX: number;
    readonly minY: number;
    readonly maxX: number;
    readonly maxY: number;
  };
}

const EARTH_RADIUS_M = 6378137;
const DEG_TO_RAD = Math.PI / 180;

function isValidFeature(feature: BundledFeature | undefined): feature is BundledFeature {
  if (!feature || !Array.isArray(feature.rings) || feature.rings.length === 0) {
    return false;
  }
  return feature.rings.some(
    (ring) =>
      Array.isArray(ring) &&
      ring.length >= 3 &&
      ring.every(
        (pt) =>
          Array.isArray(pt) &&
          pt.length >= 2 &&
          Number.isFinite(pt[0]) &&
          Number.isFinite(pt[1]),
      ),
  );
}

function computePolygonCentroid(ring: Ring2D): Point2D {
  if (ring.length === 0) return [0, 0];
  let signedArea = 0;
  let cx = 0;
  let cy = 0;

  for (let i = 0; i < ring.length; i++) {
    const [x0, y0] = ring[i];
    const [x1, y1] = ring[(i + 1) % ring.length];
    const cross = x0 * y1 - x1 * y0;
    signedArea += cross;
    cx += (x0 + x1) * cross;
    cy += (y0 + y1) * cross;
  }

  if (Math.abs(signedArea) < 1e-6) {
    let sx = 0;
    let sy = 0;
    for (const [x, y] of ring) {
      sx += x;
      sy += y;
    }
    return [sx / ring.length, sy / ring.length];
  }

  const factor = 1 / (3 * signedArea);
  return [cx * factor, cy * factor];
}

function computeBounds(rings: readonly Ring2D[]) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const ring of rings) {
    for (const [x, y] of ring) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  return { minX, minY, maxX, maxY };
}

function makeRectRing(cx: number, cy: number, w: number, h: number): Ring2D {
  const hw = w / 2;
  const hh = h / 2;
  return [
    [cx - hw, cy - hh],
    [cx + hw, cy - hh],
    [cx + hw, cy + hh],
    [cx - hw, cy + hh],
    [cx - hw, cy - hh],
  ];
}

export function buildSchematicGeometry(
  roofs: readonly RoofScenarioConfig[],
): FootprintGeometryDataset {
  const footprints = {} as Record<RoofId, ProjectedFootprint>;
  const cols = 2;
  const cellGap = 35;
  const maxWidth = Math.max(...roofs.map((r) => Math.sqrt(r.areaM2 * 1.45)));
  const maxHeight = Math.max(...roofs.map((r) => r.areaM2 / Math.sqrt(r.areaM2 * 1.45)));

  roofs.forEach((roof, index) => {
    const col = index % cols;
    const row = Math.floor(index / cols);
    const aspect = 1.45;
    const width = Math.sqrt(roof.areaM2 * aspect);
    const height = roof.areaM2 / width;

    const cx = col * (maxWidth + cellGap) + maxWidth / 2;
    const cy = (1 - row) * (maxHeight + cellGap) + maxHeight / 2;
    const ring = makeRectRing(cx, cy, width, height);

    footprints[roof.id] = {
      roofId: roof.id,
      objectId: roof.objectId,
      ringsMeters: [ring],
      centroidMeters: [cx, cy],
      schematicHeightM: roof.schematicHeightM,
      boundsMeters: computeBounds([ring]),
    };
  });

  const allBounds = computeBounds(
    Object.values(footprints).flatMap((fp) => fp.ringsMeters),
  );

  const pavedCenter: Point2D = [
    (allBounds.minX + allBounds.maxX) / 2,
    allBounds.minY + 45,
  ];
  const gardenCenter: Point2D = [allBounds.maxX - 40, allBounds.minY + 35];

  return {
    mode: 'schematic',
    viewLabel: 'Schematic view',
    footprints,
    contextBuildings: [],
    contextStreets: [],
    contextCatchBasins: [],
    contextContours: [],
    blockDrainage: {
      pavedLotRingMeters: makeRectRing(pavedCenter[0], pavedCenter[1], 80, 60),
      pavedLotCenterMeters: pavedCenter,
      gardenZoneRingMeters: makeRectRing(gardenCenter[0], gardenCenter[1], 24, 15),
      gardenZoneCenterMeters: gardenCenter,
      southBasinCenterMeters: [allBounds.maxX - 10, allBounds.minY + 20],
      southBasinElevM: null,
      northOutletCenterMeters: [allBounds.maxX + 20, allBounds.maxY],
      northOutletElevM: null,
      southBasinLabel: roofs[0]?.objectId === 174791 ? 'CB-61879' : 'Modeled drainage',
      northOutletLabel: roofs[0]?.objectId === 174791 ? 'Outlet O-NE' : 'Modeled outlet',
    },
    boundsMeters: allBounds,
  };
}

export function loadFootprintGeometry(
  roofs: readonly RoofScenarioConfig[],
  payload: BundledFootprintsPayload = bundledFootprints as BundledFootprintsPayload,
  contextPayload: BundledContextPayload = bundledContext as BundledContextPayload,
): FootprintGeometryDataset {
  const featureByOid = new Map<number, BundledFeature>();
  for (const feature of payload.features ?? []) {
    if (isValidFeature(feature)) {
      featureByOid.set(feature.objectId, feature);
    }
  }

  const allPresent = roofs.every((roof) => featureByOid.has(roof.objectId));
  if (!allPresent) {
    return buildSchematicGeometry(roofs);
  }

  let lonSum = 0;
  let latSum = 0;
  let ptCount = 0;
  for (const roof of roofs) {
    const feature = featureByOid.get(roof.objectId)!;
    for (const ring of feature.rings) {
      for (const [lon, lat] of ring) {
        lonSum += lon;
        latSum += lat;
        ptCount += 1;
      }
    }
  }

  const refLon = lonSum / ptCount;
  const refLat = latSum / ptCount;
  const cosRefLat = Math.cos(refLat * DEG_TO_RAD);

  const projectPoint = ([lon, lat]: readonly number[]): Point2D => {
    const x = (lon - refLon) * DEG_TO_RAD * EARTH_RADIUS_M * cosRefLat;
    const y = (lat - refLat) * DEG_TO_RAD * EARTH_RADIUS_M;
    return [x, y];
  };

  const footprints = {} as Record<RoofId, ProjectedFootprint>;
  for (const roof of roofs) {
    const feature = featureByOid.get(roof.objectId)!;
    const ringsMeters = feature.rings.map((ring) => ring.map(projectPoint));
    const centroidMeters = computePolygonCentroid(ringsMeters[0]);
    footprints[roof.id] = {
      roofId: roof.id,
      objectId: roof.objectId,
      ringsMeters,
      centroidMeters,
      schematicHeightM: roof.schematicHeightM,
      boundsMeters: computeBounds(ringsMeters),
    };
  }

  const contextBuildings: ProjectedContextBuilding[] = (contextPayload.buildings ?? []).map(
    (b) => ({
      objectId: b.objectId,
      ringsMeters: b.rings.map((ring) => ring.map(projectPoint)),
      schematicHeightM: 5.5 + (b.objectId % 5) * 0.6,
    }),
  );

  const contextStreets: ProjectedContextStreet[] = (contextPayload.streets ?? []).map((s) => ({
    objectId: s.objectId,
    name: s.name,
    pathsMeters: s.paths.map((path) => path.map(projectPoint)),
  }));

  const contextCatchBasins: ProjectedCatchBasin[] = (contextPayload.catchBasins ?? []).map(
    (cb) => ({
      objectId: cb.objectId,
      assetId: cb.assetId,
      descr: cb.descr,
      elevationM: cb.elevationM,
      positionMeters: projectPoint([cb.lon, cb.lat]),
    }),
  );

  const contextContours: ProjectedContour[] = (contextPayload.contours ?? []).map((c) => ({
    objectId: c.objectId,
    elevationM: c.elevationM,
    pathsMeters: c.paths.map((path) => path.map(projectPoint)),
  }));

  // Locate real Brampton catch basins CB-61879 (south corridor) and CB-56838 (north corridor)
  const cbSouth = contextCatchBasins.find((c) => c.assetId === 61879);
  const cbNorth = contextCatchBasins.find((c) => c.assetId === 56838);

  const southBasinPos: Point2D = cbSouth
    ? cbSouth.positionMeters
    : [-75, -355];
  const northOutletPos: Point2D = cbNorth
    ? cbNorth.positionMeters
    : [305, 250];

  // Modeled paved courtyard south-west of C draining downhill to CB-61879
  const cCenter = footprints.C.centroidMeters;
  const pavedCenter: Point2D = [cCenter[0] - 108, cCenter[1] - 115];
  const pavedLotRingMeters: Ring2D = [
    [pavedCenter[0] - 42, pavedCenter[1] - 24],
    [pavedCenter[0] + 40, pavedCenter[1] - 20],
    [pavedCenter[0] + 34, pavedCenter[1] + 22],
    [pavedCenter[0] - 42, pavedCenter[1] + 18],
    [pavedCenter[0] - 42, pavedCenter[1] - 24],
  ];

  // Feasible green-strip rain garden zone (180 m² footprint) east of CB-61879
  const gardenCenter: Point2D = [southBasinPos[0] + 205, southBasinPos[1] - 32];
  const gardenZoneRingMeters = makeRectRing(gardenCenter[0], gardenCenter[1], 24, 14);

  const boundsMeters = computeBounds([
    ...Object.values(footprints).flatMap((fp) => fp.ringsMeters),
    pavedLotRingMeters,
    gardenZoneRingMeters,
  ]);

  return {
    mode: 'real',
    viewLabel: 'Real Brampton building footprints',
    footprints,
    contextBuildings,
    contextStreets,
    contextCatchBasins,
    contextContours,
    blockDrainage: {
      pavedLotRingMeters,
      pavedLotCenterMeters: pavedCenter,
      gardenZoneRingMeters,
      gardenZoneCenterMeters: gardenCenter,
      southBasinCenterMeters: southBasinPos,
      southBasinElevM: cbSouth?.elevationM ?? null,
      northOutletCenterMeters: northOutletPos,
      northOutletElevM: cbNorth?.elevationM ?? null,
      southBasinLabel: cbSouth ? `CB-${cbSouth.assetId}` : 'Modeled drainage',
      northOutletLabel: cbNorth ? `Outlet O-NE · CB-${cbNorth.assetId}` : 'Modeled outlet',
    },
    boundsMeters,
  };
}

export function loadCityGeometry(cityId: CityId): FootprintGeometryDataset {
  if (cityId === 'brampton') {
    return loadFootprintGeometry(CITIES.brampton.roofs);
  }

  const oak = bundledOakville as {
    candidates: Array<{ objectId: number; rings: readonly (readonly (readonly number[])[])[] }>;
    contextBuildings: Array<{ objectId: number; rings: readonly (readonly (readonly number[])[])[] }>;
    streets: Array<{ objectId: number; name: string; paths: readonly (readonly (readonly number[])[])[] }>;
    contours?: Array<{
      objectId: number;
      elevationM: number;
      paths: readonly (readonly (readonly number[])[])[];
    }>;
  };

  const payloads: BundledFootprintsPayload = {
    features: oak.candidates.map((c) => ({ objectId: c.objectId, rings: c.rings })),
  };
  const ctx: BundledContextPayload = {
    buildings: oak.contextBuildings,
    streets: oak.streets,
    catchBasins: [],
    contours: oak.contours ?? [],
  };

  const ds = loadFootprintGeometry(CITIES.oakville.roofs, payloads, ctx);
  const bnds = ds.boundsMeters;

  const southBasin: Point2D = [(bnds.minX + bnds.maxX) / 2 - 20, bnds.minY - 30];
  const northOutlet: Point2D = [bnds.maxX + 40, bnds.maxY - 20];
  const pavedCenter: Point2D = [southBasin[0] - 95, southBasin[1] - 12];
  const gardenCenter: Point2D = [southBasin[0] + 110, southBasin[1] - 12];

  const pavedLotRingMeters = [
    [pavedCenter[0] - 38, pavedCenter[1] - 22],
    [pavedCenter[0] + 38, pavedCenter[1] - 18],
    [pavedCenter[0] + 32, pavedCenter[1] + 20],
    [pavedCenter[0] - 38, pavedCenter[1] + 16],
    [pavedCenter[0] - 38, pavedCenter[1] - 22],
  ] as Ring2D;
  const gardenZoneRingMeters = makeRectRing(gardenCenter[0], gardenCenter[1], 24, 14);

  return {
    ...ds,
    viewLabel: 'Real Oakville building footprints and contours',
    boundsMeters: computeBounds([
      ...Object.values(ds.footprints).flatMap((fp) => fp.ringsMeters),
      pavedLotRingMeters,
      gardenZoneRingMeters,
    ]),
    blockDrainage: {
      pavedLotRingMeters,
      pavedLotCenterMeters: pavedCenter,
      gardenZoneRingMeters,
      gardenZoneCenterMeters: gardenCenter,
      southBasinCenterMeters: southBasin,
      southBasinElevM: null,
      northOutletCenterMeters: northOutlet,
      northOutletElevM: null,
      southBasinLabel: 'Modeled drainage',
      northOutletLabel: 'Modeled outlet',
    },
  };
}

export async function fetchLiveFootprints(
  queryUrl: string,
  roofs: readonly RoofScenarioConfig[],
): Promise<FootprintGeometryDataset> {
  try {
    const response = await fetch(queryUrl);
    if (!response.ok) {
      return buildSchematicGeometry(roofs);
    }
    const raw = (await response.json()) as {
      spatialReference?: { wkid?: number };
      features?: Array<{
        attributes?: { OBJECTID?: number };
        geometry?: { rings?: Ring2D[] };
      }>;
    };
    const payload: BundledFootprintsPayload = {
      sourceUrl: queryUrl,
      spatialReference: raw.spatialReference,
      features: (raw.features ?? []).map((f) => ({
        objectId: Number(f.attributes?.OBJECTID),
        rings: f.geometry?.rings ?? [],
      })),
    };
    return loadFootprintGeometry(roofs, payload);
  } catch {
    return buildSchematicGeometry(roofs);
  }
}
