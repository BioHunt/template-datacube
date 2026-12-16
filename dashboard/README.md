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

# 1c. optional: "Validation" tab (4DMED-Sea against Argo profiles); needs the outputs of
#     validation/validate_insitu.py in outputs/ianos/validation/
python dashboard/export_validation.py outputs/ianos

# 2. serve the folder and open http://localhost:8000
python -m http.server -d dashboard 8000
```

Exporting another storm adds it to `data/index.json`; a storm selector then appears in the
header.

Links can open a given view: `?storm=<id>`, `?tab=map|levels|cube|validation`, `?var=temperature|salinity|density|chlorophyll|speed_geo`.

## Another storm

```bash
# same code as Sections 0-1 of the notebook, run for another track (downloads from the remote cubes)
python dashboard/process_storm.py Apollo data/medicanes/low_res_track/Apollo.csv
python dashboard/export_data.py outputs/apollo
```

The 4DMED cube covers 2016-01-01 to 2022-08-01, so later storms (e.g. Helios, February 2023)
cannot be processed.

## Online

`.github/workflows/pages.yml` publishes this folder to GitHub Pages on every push to `main`
(one-time setup: repository Settings → Pages → Source: *GitHub Actions*). The data in
`dashboard/data/` must be committed for the published site to show it, except the cube files
(`cube_*.bin.gz`, ~400 MB per storm): the workflow runs `export_cube.py` for the storms listed in
its `CUBE_STORMS` (Ianos; a Pages site may not exceed 1 GB) and caches them between runs.

## What is on screen

| Area | Content |
|---|---|
| **Layers** (left) | variables (tick = level plots and sections, click the name = map layer), the three depth levels, value / change since the first date, averaging box (1, 9, 25 pixels), selected pixel, map layers |
| **Map** tab | OpenStreetMap + 4DMED field, storm track, storm position (cross), selected pixel and its averaging box. Click to select the nearest track pixel; the status bar gives the value under the cursor |
| **Level plots** tab | one map per selected variable and depth level |
| **3D cube** tab | all exported depth levels (3–100 m) as stacked layers and the along-track section as a curtain, for the variable chosen in its toolbar (the same as on the map), with the mixed-layer depth, the storm position and the pixels crossed that day drawn on the section. After `export_cube.py`, three sliders cut the full cube (3–150 m) with movable planes (white frames): a **depth slice** (horizontal), a **latitude slice** (vertical, west–east) and a **longitude slice** (vertical, south–north); follows the date, track time, pixel and averaging box live. Drag to rotate, scroll to zoom, click the section to select a pixel |
| **Validation** tab | shown when `validation.json` exists for the storm. Error statistics of 4DMED-Sea against Argo profiles (table and curves by depth, for all profiles or for those near the track before / after the storm), the selected Argo profile against the collocated 4DMED-Sea profile (temperature, salinity, density, chlorophyll, mixed-layer depth), and the change after − before the storm in Argo against 4DMED-Sea. The Argo profiles are also a map layer (large dots: profiles of the selected date); click one to open it in the tab |
| **Vertical sections** (right) | along the track for the selected date · time evolution of the selected pixel · along the track with each profile on its passage day |
| **Bottom bar** | 4DMED date player and track-time player (the date follows the track when locked), each with a random-jump button |

White lines on the sections are the mixed-layer depth (solid) and, for chlorophyll, the
deep chlorophyll maximum (dotted). When *Velocities* is shown on the map or in the level plots,
arrows give the current direction (one every 6 grid cells, length proportional to the speed).

## Files

- `export_data.py` — NetCDF → `data/<storm>/` (`meta.json` + gzipped 16-bit arrays, 4095 levels
  between each variable's min and max; a display product, not an archive)
- `process_storm.py` — runs the notebook's Sections 0–1 for another storm → `outputs/<storm>/`
- `export_cube.py` — remote datacube → `data/<storm>/cube_<var>_t<i>.bin.gz`, all depths, one file
  per variable and date, loaded on demand
- `export_validation.py` — `outputs/<storm>/validation/` → `data/<storm>/validation.json` and
  `validation.bin.gz` (float32 profiles), read by the Validation tab
- `index.html`, `style.css`, `app.js`, `cube3d.js`, `validation.js` — the app, no build step
- `vendor/` — Leaflet 1.9.4, three.js r160
