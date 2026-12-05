# Catchment Shift

Catchment Shift simulates rooftop runoff and lets stormwater planners move rainwater tank groups directly on an interactive Brampton neighbourhood map while comparing their plan against the optimal layout.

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

To refresh the bundled City of Brampton footprints and street network from ArcGIS (offline copies are already bundled in `src/data/footprints.json` and `src/data/context.json`):

```bash
npm run fetch-footprints
npm run fetch-context
```

## Demo Sequence

1. **Initial scene (10 mm):** Opens at `A×2 + B×1` (**Your placement: 68.7 m³**, **Best placement: 120.0 m³** `C×2 + D×1`) over a tilted neighbourhood scene with surrounding Brampton buildings and `SEARCH_NAME` street labels.
2. **Move tanks directly:** Drag the `2×40 m³` tray from Roof **A** onto Roof **D** (or click the tray then click Roof **D** / press `D`). Target roofs highlight with a live capture preview, and dropping updates **Your placement** to `D×2 + B×1` (**100.8 m³**).
3. **Undo & Find best placement:** Click **Undo** to revert to `A×2 + B×1`, or click **Find best placement** to move tanks to `C×2 + D×1` (**120.0 m³**) with animated roof color transitions and per-roof uncaptured delta callouts.
4. **Inspect & scrub the storm:** Click any roof (e.g. **Roof C**) to open its compact proportional flow diagram (**Captured / Bypass / Overflow**), **Connectable share**, **Available for installation**, and local switch threshold (`Near this switch: the second tank goes to D at 60% and to C at 61%`). Use **Play storm** or the **Cumulative rainfall** scrubber (`0–40 mm`, with `10 mm` and `30 mm` presets — at `30 mm`, both plans tie at `120.0 m³`).

## Data Sources & Model Assumptions

- **Candidate & context footprints:** City of Brampton public ArcGIS `Building_Footprints/FeatureServer/0` (`OBJECTID`s `174791`, `174764`, `174763`, `174771` plus 183 surrounding buildings), with horizontal footprint areas used as a roof area proxy and schematic building heights for display.
- **Street network:** City of Brampton `Brampton_Plan_Schedule_3C_Streets_Network/FeatureServer/0` (`SEARCH_NAME` labels).
- **Defaults:** `10 mm` rainfall (`0–40 mm`), `0.90` runoff coefficient, and three initially empty `40 m³` tanks (`120 m³` capacity) constrained to a `2 + 1` split across two eligible sites.
