# Datacube viewer

A static web page (no build step, no server code) that explores the cubes of `cubes/`: a map, plots of
several levels, a 3-D cube with movable slices, and sections and time series at a point. The cubes are
built by the `datacube` package at the root of the repository, from any data it reads.

## Run

```bash
python -m datacube demo              # from the root of the repository: a synthetic cube
python -m datacube serve             # http://localhost:8000
```

Any static server of this folder works too (`python -m http.server` here). Opening `index.html` as a
file does not: the browser refuses to load the cubes from `file://`.

URL parameters: `?cube=<id>` (the cube shown first), `&var=<variable>`, `&tab=map|levels|cube`.

## What is on screen

| Area | Content |
|---|---|
| **Header** | title of the cube, menu of the cubes (when there are several), buttons to show or hide the side panels |
| **Layers** (left) | the dataset (extent, period, source, processing notes) · variables (tick = level plots and sections, click the name = map layer) · up to three levels, each movable to any level of the cube · *Value* or *Change since* the first time step · vertical axis of the cube and sections: *Levels* or *Time* · selected point, movable cell by cell · map layers and field opacity |
| **Map** tab | OpenStreetMap and the field of the map layer at the level and time shown, the extent of the data, the paths given at the build with the position at the time shown, the selected point and its west–east and south–north lines. Click to select a point; the status bar gives the value under the cursor |
| **Level plots** tab | one map per selected variable and level |
| **3D cube** tab | the levels of the cube as stacked layers and three movable slices (white frames): latitude (west–east), longitude (south–north) and level (or time step). With *time* as the vertical axis, the cube is longitude × latitude × time, for a cube without depth or for one level. Drag to rotate, scroll to zoom, click a slice or a layer to select a point |
| **Sections** (right) | west–east and south–north sections through the selected point · the column at the point over time · the time series at the point and level |
| **Bottom bar** | time and level players, each with a random-jump button |

Panels can be resized by dragging their edges; the layout is remembered by the browser.

## Files

- `index.html`, `style.css`, `app.js` (map, level plots, sections, panels), `cube3d.js` (3-D cube)
- `vendor/` — Leaflet 1.9.4, three.js r160
- `cubes/` — written by `python -m datacube`, not committed:
  - `index.json` — the list of the cubes, in the order of the menu
  - `<id>/meta.json` — grid, times, levels, variables (label, units, colour scale, range), paths, notes
  - `<id>/<variable>_t<i>.bin.gz` — one file per variable and time step, loaded on demand

## Data format

`<variable>_t<i>.bin.gz` is a gzip of little-endian `uint16` values in the order `[level][lat][lon]`
(latitude and longitude increasing). Each value is a level from 0 to 4095 between the `min` and `max` of
the variable in `meta.json`, linear, or in `log10` when `log` is true; 65535 is no data. Along each row
the values are stored as differences from the previous one (modulo 65536), which gzip compresses
better. This is a display product, about 1/4000 of the range: keep the cube saved with `--save` for
analysis.

The browser keeps at most about 1.2 GB of decoded data and forgets the oldest time steps beyond it.
