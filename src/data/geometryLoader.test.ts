import { describe, expect, it } from 'vitest';
import { SCENARIO_ROOFS } from './scenario';
import { loadCityGeometry, loadFootprintGeometry } from './geometryLoader';

describe('geometryLoader', () => {
  it('loads real bundled Brampton building footprints offline', () => {
    const dataset = loadFootprintGeometry(SCENARIO_ROOFS);
    expect(dataset.mode).toBe('real');
    expect(dataset.viewLabel).toBe('Real Brampton building footprints');
    for (const roof of SCENARIO_ROOFS) {
      const fp = dataset.footprints[roof.id];
      expect(fp).toBeDefined();
      expect(fp.objectId).toBe(roof.objectId);
      expect(fp.ringsMeters.length).toBeGreaterThan(0);
      expect(fp.ringsMeters[0].length).toBeGreaterThanOrEqual(4);
    }
  });

  it('loads real bundled Oakville footprints, streets, and terrain contours offline', () => {
    const oakville = loadCityGeometry('oakville');
    expect(oakville.mode).toBe('real');
    expect(oakville.viewLabel).toBe('Real Oakville building footprints and contours');
    expect(oakville.contextStreets.length).toBeGreaterThan(0);
    expect(oakville.contextContours.length).toBeGreaterThan(0);
    expect(oakville.contextContours.every((contour) => Number.isFinite(contour.elevationM))).toBe(true);
    expect(oakville.contextContours.some((contour) => contour.pathsMeters.some((path) => path.length >= 2))).toBe(true);
    expect(oakville.footprints.A.ringsMeters[0].length).toBeGreaterThanOrEqual(4);
    expect(oakville.blockDrainage.southBasinLabel).toBe('Modeled drainage');
    expect(oakville.blockDrainage.southBasinElevM).toBeNull();
    expect(oakville.blockDrainage.northOutletElevM).toBeNull();
  });

  it('falls back to area-proportional schematic view when polygons are unavailable', () => {
    const dataset = loadFootprintGeometry(SCENARIO_ROOFS, { features: [] });
    expect(dataset.mode).toBe('schematic');
    expect(dataset.viewLabel).toBe('Schematic view');
    const areaFromBounds = (id: 'A' | 'B' | 'C' | 'D') => {
      const b = dataset.footprints[id].boundsMeters;
      return (b.maxX - b.minX) * (b.maxY - b.minY);
    };
    expect(areaFromBounds('A')).toBeCloseTo(18137, 3);
    expect(areaFromBounds('B')).toBeCloseTo(13340, 3);
    expect(areaFromBounds('C')).toBeCloseTo(11897, 3);
    expect(areaFromBounds('D')).toBeCloseTo(9590, 3);
  });
});
