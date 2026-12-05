import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outPath = path.resolve(__dirname, '../src/data/oakville.json');

const BBOX = {
  minLat: 43.4465,
  minLon: -79.6885,
  maxLat: 43.4535,
  maxLon: -79.6775,
};

function roundCoord(v) {
  return Math.round(v * 1e6) / 1e6;
}

function approxAreaM2(ring) {
  if (ring.length < 3) return 0;
  const lat0 = ring[0][1] * (Math.PI / 180);
  const cosLat = Math.cos(lat0);
  const R = 6378137;
  const deg = Math.PI / 180;
  const pts = ring.map(([lon, lat]) => [lon * deg * R * cosLat, lat * deg * R]);
  let sum = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    sum += pts[i][0] * pts[i + 1][1] - pts[i + 1][0] * pts[i][1];
  }
  return Math.abs(sum) / 2;
}

async function main() {
  const query = `[out:json][timeout:15];(way[building](${BBOX.minLat},${BBOX.minLon},${BBOX.maxLat},${BBOX.maxLon});way[highway][name](${BBOX.minLat},${BBOX.minLon},${BBOX.maxLat},${BBOX.maxLon}););out body;>;out skel qt;`;
  const res = await fetch('https://overpass-api.de/api/interpreter', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': 'CatchmentShift/1.0',
      Accept: '*/*',
    },
    body: 'data=' + encodeURIComponent(query),
  });
  if (!res.ok) throw new Error(`Overpass failed: ${res.status}`);
  const data = await res.json();

  const nodes = new Map();
  for (const el of data.elements ?? []) {
    if (el.type === 'node') {
      nodes.set(el.id, [roundCoord(el.lon), roundCoord(el.lat)]);
    }
  }

  const allBuildings = [];
  const streets = [];

  for (const el of data.elements ?? []) {
    if (el.type !== 'way' || !Array.isArray(el.nodes)) continue;
    const pts = el.nodes.map((id) => nodes.get(id)).filter(Boolean);
    if (pts.length < 2) continue;

    if (el.tags?.building && pts.length >= 4) {
      const closed =
        pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]
          ? pts
          : [...pts, pts[0]];
      const area = Math.round(approxAreaM2(closed));
      if (area >= 120) {
        allBuildings.push({ objectId: el.id, areaM2: area, rings: [closed] });
      }
    } else if (el.tags?.highway && el.tags?.name) {
      streets.push({ objectId: el.id, name: el.tags.name, paths: [pts] });
    }
  }

  allBuildings.sort((a, b) => b.areaM2 - a.areaM2);
  const candidates = allBuildings.slice(0, 4);
  const candIds = new Set(candidates.map((c) => c.objectId));
  const contextBuildings = allBuildings.filter((b) => !candIds.has(b.objectId));

  const payload = {
    city: 'Oakville',
    source: 'OpenStreetMap / Overpass (Speers Rd & Cross Ave block, Oakville, ON)',
    candidates,
    contextBuildings,
    streets,
  };

  await fs.writeFile(outPath, JSON.stringify(payload) + '\n', 'utf8');
  console.log(
    `Saved Oakville: 4 candidates (${candidates.map((c) => `${c.objectId}:${c.areaM2}m2`).join(', ')}), ${contextBuildings.length} context buildings, ${streets.length} streets`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
