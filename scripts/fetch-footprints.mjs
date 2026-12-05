import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const QUERY_URL =
  'https://services3.arcgis.com/rl7ACuZkiFsmDA2g/arcgis/rest/services/Building_Footprints/FeatureServer/0/query' +
  '?where=OBJECTID%20IN%20%28174791%2C174764%2C174763%2C174771%29' +
  '&outFields=OBJECTID&outSR=4326&returnZ=false&returnM=false&returnGeometry=true&f=pjson';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outPath = path.resolve(__dirname, '../src/data/footprints.json');

async function main() {
  const response = await fetch(QUERY_URL);
  if (!response.ok) {
    throw new Error(`ArcGIS request failed with HTTP ${response.status}`);
  }
  const raw = await response.json();
  if (!Array.isArray(raw.features) || raw.features.length === 0) {
    throw new Error('ArcGIS response contained no features');
  }

  const normalized = {
    sourceUrl: QUERY_URL,
    spatialReference: raw.spatialReference ?? { wkid: 4326 },
    features: raw.features
      .map((f) => ({
        objectId: Number(f.attributes?.OBJECTID),
        rings: f.geometry?.rings ?? [],
      }))
      .sort((a, b) => a.objectId - b.objectId),
  };

  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, JSON.stringify(normalized, null, 2) + '\n', 'utf8');
  console.log(`Saved ${normalized.features.length} building footprints to ${outPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
