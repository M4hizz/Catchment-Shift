import bundledFootprints from './footprints.json';
import type { RoofId, RoofScenarioConfig } from './scenario';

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

export interface ProjectedFootprint {
  readonly roofId: RoofId;
  readonly objectId: number;
  readonly ringsMeters: readonly Ring2D[];
  readonly centroidMeters: Point2D;
  readonly boundsMeters: {
    readonly minX: number;
    readonly minY: number;
    readonly maxX: number;
    readonly maxY: number;
  };
}

export interface FootprintGeometryDataset {
  readonly mode: 'real' | 'schematic';
  readonly viewLabel: string;
  readonly footprints: Record<RoofId, ProjectedFootprint>;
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
    const hw = width / 2;
    const hh = height / 2;

    const ring: Ring2D = [
      [cx - hw, cy - hh],
      [cx + hw, cy - hh],
      [cx + hw, cy + hh],
      [cx - hw, cy + hh],
      [cx - hw, cy - hh],
    ];

    footprints[roof.id] = {
      roofId: roof.id,
      objectId: roof.objectId,
      ringsMeters: [ring],
      centroidMeters: [cx, cy],
      boundsMeters: {
        minX: cx - hw,
        minY: cy - hh,
        maxX: cx + hw,
        maxY: cy + hh,
      },
    };
  });

  const allBounds = computeBounds(
    Object.values(footprints).flatMap((fp) => fp.ringsMeters),
  );

  return {
    mode: 'schematic',
    viewLabel: 'Schematic view',
    footprints,
    boundsMeters: allBounds,
  };
}

export function loadFootprintGeometry(
  roofs: readonly RoofScenarioConfig[],
  payload: BundledFootprintsPayload = bundledFootprints as BundledFootprintsPayload,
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

  // Compute reference center in WGS84 across all four roofs for local tangent-plane projection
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
      boundsMeters: computeBounds(ringsMeters),
    };
  }

  const boundsMeters = computeBounds(
    Object.values(footprints).flatMap((fp) => fp.ringsMeters),
  );

  return {
    mode: 'real',
    viewLabel: 'Real Brampton building footprints',
    footprints,
    boundsMeters,
  };
}

/**
 * Ready-to-use live ArcGIS fetcher kept separate from scenario assumptions
 * so the geometry dataset can be refreshed or loaded dynamically when online.
 */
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
