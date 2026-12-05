import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BBOX = {
  minLon: -79.7205,
  minLat: 43.7425,
  maxLon: -79.7045,
  maxLat: 43.7555,
};

const BLOCK_BBOX = {
  minLon: -79.7178,
  minLat: 43.7445,
  maxLon: -79.707,
  maxLat: 43.7532,
};

const CANDIDATE_OIDS = new Set([174791, 174764, 174763, 174771]);
const BBOX_PARAM = `${BBOX.minLon},${BBOX.minLat},${BBOX.maxLon},${BBOX.maxLat}`;
const BLOCK_BBOX_PARAM = `${BLOCK_BBOX.minLon},${BLOCK_BBOX.minLat},${BLOCK_BBOX.maxLon},${BLOCK_BBOX.maxLat}`;

const BUILDINGS_URL =
  'https://services3.arcgis.com/rl7ACuZkiFsmDA2g/arcgis/rest/services/Building_Footprints/FeatureServer/0/query' +
  `?geometry=${encodeURIComponent(BBOX_PARAM)}&geometryType=esriGeometryEnvelope&inSR=4326` +
  '&spatialRel=esriSpatialRelIntersects&outFields=OBJECTID&outSR=4326' +
  '&returnZ=false&returnM=false&returnGeometry=true&resultRecordCount=500&f=json';

const STREETS_URL =
  'https://services3.arcgis.com/rl7ACuZkiFsmDA2g/arcgis/rest/services/Brampton_Plan_Schedule_3C_Streets_Network/FeatureServer/0/query' +
  `?geometry=${encodeURIComponent(BBOX_PARAM)}&geometryType=esriGeometryEnvelope&inSR=4326` +
  '&spatialRel=esriSpatialRelIntersects&outFields=OBJECTID,SEARCH_NAME&outSR=4326' +
  '&returnZ=false&returnM=false&returnGeometry=true&resultRecordCount=500&f=json';

const CATCH_BASINS_URL =
  'https://services3.arcgis.com/rl7ACuZkiFsmDA2g/arcgis/rest/services/Catch_Basins/FeatureServer/0/query' +
  `?geometry=${encodeURIComponent(BLOCK_BBOX_PARAM)}&geometryType=esriGeometryEnvelope&inSR=4326` +
  '&spatialRel=esriSpatialRelIntersects&outFields=OBJECTID,ELEVATION,ID,DESCR&outSR=4326' +
  '&returnGeometry=true&resultRecordCount=300&f=json';

const CONTOURS_URL =
  'https://services3.arcgis.com/rl7ACuZkiFsmDA2g/arcgis/rest/services/Contour_Lines/FeatureServer/0/query' +
  `?geometry=${encodeURIComponent(BLOCK_BBOX_PARAM)}&geometryType=esriGeometryEnvelope&inSR=4326` +
  '&spatialRel=esriSpatialRelIntersects&outFields=OBJECTID,ELEVATION&outSR=4326' +
  '&returnGeometry=true&resultRecordCount=250&f=json';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outPath = path.resolve(__dirname, '../src/data/context.json');

function roundCoord(val) {
  return Math.round(val * 1e6) / 1e6;
}

function roundPoints(pts) {
  return pts.map(([lon, lat]) => [roundCoord(lon), roundCoord(lat)]);
}

function clipPathToBbox(pts, box) {
  // Keep points inside or immediately adjacent to bbox to keep bundle light
  const pad = 0.002;
  return pts.filter(
    ([lon, lat]) =>
      lon >= box.minLon - pad &&
      lon <= box.maxLon + pad &&
      lat >= box.minLat - pad &&
      lat <= box.maxLat + pad,
  );
}

async function main() {
  const [bRes, sRes, cbRes, ctRes] = await Promise.all([
    fetch(BUILDINGS_URL),
    fetch(STREETS_URL),
    fetch(CATCH_BASINS_URL),
    fetch(CONTOURS_URL),
  ]);
  if (!bRes.ok) throw new Error(`Buildings fetch failed: ${bRes.status}`);
  if (!sRes.ok) throw new Error(`Streets fetch failed: ${sRes.status}`);
  if (!cbRes.ok) throw new Error(`Catch basins fetch failed: ${cbRes.status}`);
  if (!ctRes.ok) throw new Error(`Contours fetch failed: ${ctRes.status}`);

  const [bJson, sJson, cbJson, ctJson] = await Promise.all([
    bRes.json(),
    sRes.json(),
    cbRes.json(),
    ctRes.json(),
  ]);

  const buildings = (bJson.features ?? [])
    .filter((f) => !CANDIDATE_OIDS.has(Number(f.attributes?.OBJECTID)))
    .map((f) => ({
      objectId: Number(f.attributes?.OBJECTID),
      rings: (f.geometry?.rings ?? []).map(roundPoints),
    }))
    .filter((b) => b.rings.length > 0);

  const streets = (sJson.features ?? [])
    .map((f) => ({
      objectId: Number(f.attributes?.OBJECTID),
      name: String(f.attributes?.SEARCH_NAME ?? '').trim(),
      paths: (f.geometry?.paths ?? []).map(roundPoints),
    }))
    .filter((s) => s.paths.length > 0);

  const catchBasins = (cbJson.features ?? [])
    .map((f) => ({
      objectId: Number(f.attributes?.OBJECTID),
      assetId: Number(f.attributes?.ID),
      descr: String(f.attributes?.DESCR ?? 'CATCHBASIN'),
      elevationM: Math.round(Number(f.attributes?.ELEVATION ?? 0) * 100) / 100,
      lon: roundCoord(f.geometry?.x ?? 0),
      lat: roundCoord(f.geometry?.y ?? 0),
    }))
    .filter((cb) => cb.lon !== 0 && cb.lat !== 0);

  // Keep 1.0m contour interval lines clipped near block so elevation slope reads clearly
  const contours = (ctJson.features ?? [])
    .filter((f) => Math.abs((Number(f.attributes?.ELEVATION ?? 0) % 1)) < 0.01)
    .map((f) => ({
      objectId: Number(f.attributes?.OBJECTID),
      elevationM: Number(f.attributes?.ELEVATION),
      paths: (f.geometry?.paths ?? [])
        .map((p) => roundPoints(clipPathToBbox(p, BLOCK_BBOX)))
        .filter((p) => p.length >= 2),
    }))
    .filter((c) => c.paths.length > 0);

  const payload = {
    bbox: BBOX,
    buildingsSource: BUILDINGS_URL,
    streetsSource: STREETS_URL,
    catchBasinsSource: CATCH_BASINS_URL,
    contoursSource: CONTOURS_URL,
    buildings,
    streets,
    catchBasins,
    contours,
  };

  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, JSON.stringify(payload) + '\n', 'utf8');
  console.log(
    `Saved ${buildings.length} buildings, ${streets.length} streets, ${catchBasins.length} catch basins, ${contours.length} 1m contours to ${outPath}`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
