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

const CONTOURS_URL =
  'https://services5.arcgis.com/QJebCdoMf4PF8fJP/arcgis/rest/services/Contours/FeatureServer/0/query';

function roundCoord(v) {
  return Math.round(v * 1e6) / 1e6;
}

function clipPathToBbox(points) {
  const pad = 0.002;
  return points.filter(
    ([lon, lat]) =>
      lon >= BBOX.minLon - pad &&
      lon <= BBOX.maxLon + pad &&
      lat >= BBOX.minLat - pad &&
      lat <= BBOX.maxLat + pad,
  );
}

function simplifyPath(points, toleranceMeters = 1) {
  if (points.length <= 2) return points.map(([lon, lat]) => [roundCoord(lon), roundCoord(lat)]);

  const latitude = points.reduce((sum, point) => sum + point[1], 0) / points.length;
  const metersPerDegreeLat = 111320;
  const metersPerDegreeLon = metersPerDegreeLat * Math.cos(latitude * Math.PI / 180);
  const projected = points.map(([lon, lat]) => [lon * metersPerDegreeLon, lat * metersPerDegreeLat]);
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const pending = [[0, points.length - 1]];
  const toleranceSquared = toleranceMeters * toleranceMeters;

  while (pending.length > 0) {
    const [start, end] = pending.pop();
    const [startX, startY] = projected[start];
    const [endX, endY] = projected[end];
    const dx = endX - startX;
    const dy = endY - startY;
    const lengthSquared = dx * dx + dy * dy;
    let farthestIndex = -1;
    let farthestDistanceSquared = toleranceSquared;

    for (let index = start + 1; index < end; index++) {
      const [x, y] = projected[index];
      const t = lengthSquared === 0
        ? 0
        : Math.max(0, Math.min(1, ((x - startX) * dx + (y - startY) * dy) / lengthSquared));
      const distanceX = x - (startX + t * dx);
      const distanceY = y - (startY + t * dy);
      const distanceSquared = distanceX * distanceX + distanceY * distanceY;
      if (distanceSquared > farthestDistanceSquared) {
        farthestDistanceSquared = distanceSquared;
        farthestIndex = index;
      }
    }

    if (farthestIndex >= 0) {
      keep[farthestIndex] = 1;
      pending.push([start, farthestIndex], [farthestIndex, end]);
    }
  }

  return points.filter((_, index) => keep[index]).map(([lon, lat]) => [roundCoord(lon), roundCoord(lat)]);
}

async function fetchContours() {
  const contourParams = new URLSearchParams({
    where: '1=1',
    geometry: `${BBOX.minLon},${BBOX.minLat},${BBOX.maxLon},${BBOX.maxLat}`,
    geometryType: 'esriGeometryEnvelope',
    inSR: '4326',
    spatialRel: 'esriSpatialRelIntersects',
    outFields: 'OBJECTID,Elevation',
    outSR: '4326',
    returnGeometry: 'true',
    resultRecordCount: '1000',
    f: 'json',
  });
  const response = await fetch(`${CONTOURS_URL}?${contourParams}`);
  if (!response.ok) throw new Error(`Oakville contours fetch failed: ${response.status}`);
  const contourData = await response.json();
  if (contourData.exceededTransferLimit) throw new Error('Oakville contour query exceeded its transfer limit');

  return (contourData.features ?? [])
    .filter((feature) => {
      const elevationM = Number(feature.attributes?.Elevation);
      return Number.isFinite(elevationM) && Math.abs(elevationM - Math.round(elevationM)) < 0.01;
    })
    .map((feature) => ({
      objectId: Number(feature.attributes?.OBJECTID),
      elevationM: Number(feature.attributes?.Elevation),
      paths: (feature.geometry?.paths ?? [])
        .map((line) => simplifyPath(clipPathToBbox(line)))
        .filter((line) => line.length >= 2),
    }))
    .filter((contour) => Number.isFinite(contour.elevationM) && contour.paths.length > 0);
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
  const contours = await fetchContours();
  const query = `[out:json][timeout:15];(way[building](${BBOX.minLat},${BBOX.minLon},${BBOX.maxLat},${BBOX.maxLon});way[highway][name](${BBOX.minLat},${BBOX.minLon},${BBOX.maxLat},${BBOX.maxLon}););out body;>;out skel qt;`;
  let data;
  try {
    const response = await fetch('https://overpass-api.de/api/interpreter', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'CatchmentShift/1.0',
        Accept: '*/*',
      },
      body: 'data=' + encodeURIComponent(query),
    });
    if (!response.ok) throw new Error(`Overpass failed: ${response.status}`);
    data = await response.json();
  } catch (error) {
    const existing = JSON.parse(await fs.readFile(outPath, 'utf8'));
    await fs.writeFile(
      outPath,
      JSON.stringify({ ...existing, contoursSource: CONTOURS_URL, contours }) + '\n',
      'utf8',
    );
    console.warn(`Overpass unavailable; updated terrain in the existing Oakville bundle: ${error.message}`);
    console.log(`Saved ${contours.length} Oakville contours to ${outPath}`);
    return;
  }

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
    contoursSource: CONTOURS_URL,
    candidates,
    contextBuildings,
    streets,
    contours,
  };

  await fs.writeFile(outPath, JSON.stringify(payload) + '\n', 'utf8');
  console.log(
    `Saved Oakville: 4 candidates (${candidates.map((c) => `${c.objectId}:${c.areaM2}m2`).join(', ')}), ${contextBuildings.length} context buildings, ${streets.length} streets, ${contours.length} contours`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
