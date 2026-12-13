# Medicane ocean response explorer

Static web dashboard to explore the 4DMED-Sea fields along a storm track. It reads the
products written by Section 1.4 of the notebook (`outputs/<storm>/`). Only the optional
depth slice of the 3D view needs the remote datacube, once, at export time.

## Run

```bash
# 1. convert the notebook products of a storm (needs xarray, netcdf4, pandas; cmocean optional)
python dashboard/export_data.py outputs/ianos

# 1b. optional: every depth level, for the movable depth slice of the 3D cube
#     (downloads a few GB from the remote cube; also needs zarr, dask, fsspec, aiohttp)
python dashboard/export_cube.py outputs/ianos

# 2. serve the folder and open http://localhost:8000
python -m http.server -d dashboard 8000
```

Exporting another storm adds it to `data/index.json`; a storm selector then appears in the
header (or use `?storm=<id>`).

## What is on screen

| Area | Content |
|---|---|
| **Layers** (left) | variables (tick = level plots and sections, click the name = map layer), the three depth levels, value / change since the first date, averaging box (1, 9, 25 pixels), selected pixel, map layers |
| **Map** tab | OpenStreetMap + 4DMED field, storm track, storm position (cross), selected pixel and its averaging box. Click to select the nearest track pixel; the status bar gives the value under the cursor |
| **Level plots** tab | one map per selected variable and depth level |
| **3D cube** tab | all exported depth levels (3–100 m) as stacked layers and the along-track section as a curtain, for the variable chosen in its toolbar (the same as on the map), with the mixed-layer depth, the storm position and the pixels crossed that day drawn on the section. After `export_cube.py`, a **depth slice** slider moves one more layer (white frame) through every depth of the cube (3–150 m); follows the date, track time, pixel and averaging box live. Drag to rotate, scroll to zoom, click the section to select a pixel |
| **Vertical sections** (right) | along the track for the selected date · time evolution of the selected pixel · along the track with each profile on its passage day |
| **Bottom bar** | 4DMED date player and track-time player (the date follows the track when locked) |

White lines on the sections are the mixed-layer depth (solid) and, for chlorophyll, the
deep chlorophyll maximum (dotted).

## Files

- `export_data.py` — NetCDF → `data/<storm>/` (`meta.json` + gzipped 16-bit arrays, 4095 levels
  between each variable's min and max; a display product, not an archive)
- `export_cube.py` — remote datacube → `data/<storm>/cube_<var>_t<i>.bin.gz`, all depths, one file
  per variable and date, loaded on demand
- `index.html`, `style.css`, `app.js`, `cube3d.js` — the app, no build step
- `vendor/` — Leaflet 1.9.4, three.js r160
