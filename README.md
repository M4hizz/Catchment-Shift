# Catchment Shift

Catchment Shift is an interactive stormwater retrofit planner for a City of Brampton industrial/commercial block. Trace runoff from roofs and paved areas to mapped catch basins, test cistern and rain-garden retrofits under a budget, and challenge plans on unseen rainfall sequences.

## Quick Start

```bash
npm install
npm run dev
```

Run unit tests and production build:

```bash
npm test
npm run build
```

Refresh bundled City of Brampton GIS data from ArcGIS (offline bundles live in `src/data/footprints.json` and `src/data/context.json`):

```bash
npm run fetch-footprints
npm run fetch-context
```

## 3-Step Workflow

1. **1. Trace runoff** — Select mapped Catch Basin **CB-61879** (`206.3 m`) or **Outlet O-NE** (`202.1 m`) to highlight upstream roofs (`B`, `C`, `D` + `P1` paved courtyard for `CB-61879`), inspect directional routes (distinguishing mapped assets, terrain-inferred surface paths from Brampton 1m contours, and assumed downspout connections), and verify site assumptions.
2. **2. Build a plan** — Switch between:
   - **3-Tank Two-Storm (`124 vs 144 m³`)**: Drag tank groups across eligible roofs (or click-to-move) and see why dry-gap non-potable reuse lets `C×2 + B×1` (`144.0 m³`) overtake `C×2 + D×1` (`124.0 m³`), plus Roof B's reuse threshold (`> 1.0 m³/day`).
   - **Mixed Retrofit under Budget**: Combine `20 m³` / `40 m³` / `2×40 m³` cisterns and a `180 m²` Rain Garden (`G1`) within an upfront spending ceiling, comparing **Least runoff to outlet** and **Most water reused** with prototype upfront and annual O&M cost estimates kept separate.
3. **3. Replay storms** — Scrub or step through **Two-Storm Teaching**, **Planning (Oct 14–18, 2024)**, **Blind Validation (Nov 2–6, 2024)**, and back-to-back vs long-gap stress tests on synchronized baseline and retrofit maps, auto-pausing before Storm 2 to inspect free tank capacity.

## Data Sources & Model Assumptions

- **City of Brampton ArcGIS layers** (bundled offline): `Building_Footprints/FeatureServer/0`, `Brampton_Plan_Schedule_3C_Streets_Network/FeatureServer/0` (`SEARCH_NAME`), `Catch_Basins/FeatureServer/0`, and `Contour_Lines/FeatureServer/0`.
- **Assumptions & scope:** Footprint areas act as roof area proxies; downspout connectivity, daily non-potable reuse, and TRCA/STEP-style capital & O&M costs are prototype planning estimates, not field-measured drainage performance or verified utility clearances.
