# Catchment Shift

Catchment Shift simulates rooftop runoff and compares where to place rainwater tanks using real Brampton building footprints and editable storm scenarios.

## Quick Start

```bash
npm install
npm run dev
```

Run tests and production build:

```bash
npm test
npm run build
```

To refresh the bundled City of Brampton building footprints from ArcGIS (offline copy already bundled in `src/data/footprints.json`):

```bash
npm run fetch-footprints
```

## Recommended 20-Second Demo Sequence

1. **Run the 10 mm storm:** Click **Run storm** to watch the biggest-roofs-first layout (`A×2 + B×1`) fill. It captures **68.7 m³** and leaves **51.3 m³ unused** tank capacity.
2. **Optimize placement:** Click **Optimize placement**. The three tank markers move on the right map to `C×2 + D×1`, then both maps automatically replay the 10 mm storm from empty tanks. The optimized layout captures **120.0 m³** (**All three tanks full**, **+51.3 m³** over baseline).
3. **Inspect and challenge the recommendation:**
   - Select **Roof C** (by clicking it on either map or using the keyboard roof tabs) to view its flow breakdown (`107.07 m³ roof runoff → 91.01 m³ reaches storage → 80.00 m³ captured`, with bypass and overflow shown separately) and the **What to verify** threshold (~60% connectable share).
   - Drop Roof C's connectable share to **50%** to watch placement shift to `D×2 + C×1` (**104.7 m³** captured), or uncheck **Available for installation** on Roof C to see placement shift to `D×2 + B×1` (**100.8 m³** captured, **19.2 m³ less than with C available**).
4. **Compare a larger storm:** Click **Reset**, then select the **30 mm** preset. Both plans fill all three tanks (**120.0 m³**) and tie (**Same capture**), with the solver retaining the baseline.

## Data Source

- **Building footprints:** City of Brampton public ArcGIS FeatureServer (`OBJECTID`s `174791`, `174764`, `174763`, `174771`), bundled offline in `src/data/footprints.json`.
- Footprint polygons are real GIS geometry and horizontal footprint areas are used as a proxy for roof catchment areas.

## Model Assumptions

- **Storm & drainage defaults:** `10 mm` rainfall (editable `0–40 mm`), `0.90` runoff coefficient, and three initially empty `40 m³` tanks (`120 m³` total capacity) placed in a `2 + 1` split across two eligible buildings. No drawdown occurs during the storm.
- **Per-roof water balance:**
  - `Runoff = area_m² × (rainfall_mm / 1000) × 0.90`
  - `Connected runoff = runoff × connectable_share` (for roofs with tanks)
  - `Captured = min(connected_runoff, tank_count × 40 m³)`
  - `Bypass = runoff − connected_runoff` (or all runoff when a roof has `0` tanks)
  - `Overflow = connected_runoff − captured`
- **Tie-breaking & eligibility:** The optimizer evaluates all ordered pairs of distinct roofs marked **Available for installation** (`12` pairs when all four roofs are eligible). The biggest-roofs-first baseline selects the two largest eligible roofs. Ties within `1e-6 m³` retain the baseline.
- **Scope:** Results represent modeled rooftop runoff capture under example scenario parameters, not measured field drainage performance, flood mitigation, or tap-water savings.
