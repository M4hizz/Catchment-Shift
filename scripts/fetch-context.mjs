import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BBOX = {
  minLon: -79.7205,
  minLat: 43.7425,
  maxLon: -79.7045,
  maxLat: 43.7555,
};

const CANDIDATE_OIDS = new Set([174791, 174764, 174763, 174771]);
const BBOX_PARAM = `${BBOX.minLon},${BBOX.minLat},${BBOX.maxLon},${BBOX.maxLat}`;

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

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outPath = path.resolve(__dirname, '../src/data/context.json');

function roundCoord(val) {
  return Math.round(val * 1e6) / 1e6;
}

function roundPoints(pts) {
  return pts.map(([lon, lat]) => [roundCoord(lon), roundCoord(lat)]);
}

async function main() {
  const [bRes, sRes] = await Promise.all([fetch(BUILDINGS_URL), fetch(STREETS_URL)]);
  if (!bRes.ok) throw new Error(`Buildings fetch failed: ${bRes.status}`);
  if (!sRes.ok) throw new Error(`Streets fetch failed: ${sRes.status}`);

  const [bJson, sJson] = await Promise.all([bRes.json(), sRes.json()]);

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

  const payload = {
    bbox: BBOX,
    buildingsSource: BUILDINGS_URL,
    streetsSource: STREETS_URL,
    buildings,
    streets,
  };

  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, JSON.stringify(payload) + '\n', 'utf8');
  console.log(
    `Saved ${buildings.length} context buildings and ${streets.length} street segments to ${outPath}`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
