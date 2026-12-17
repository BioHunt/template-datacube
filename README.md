# template-datacube

Turn any gridded or point data into a datacube (time, depth or height, latitude, longitude) and explore
it in the browser: a map, plots of several levels, a 3-D cube with movable slices, and vertical
sections and time series at any point.

The viewer comes from the dashboard of the EarthCODE hackathon project on Medicane Ianos
([origin](#origin)), made generic: it reads any cube built by the `datacube` package of this
repository, from a file, a folder or a URL.

| Folder or file | What it is |
|---|---|
| `datacube/` | Python package: source → standard cube → files of the viewer. Command line `python -m datacube` |
| `dashboard/` | The viewer: static HTML and JavaScript, no build step. It reads its cubes from `dashboard/cubes/` |
| `datacube/mcp_server.py`, `.mcp.json` | MCP server: lets an assistant such as Claude Code inspect data and build cubes |
| `build_cube_for_cwl.ipynb`, `cwl/` | The same build as a CWL tool, generated from the notebook, run in a container |
| `.github/workflows/` | `pages.yml` publishes the viewer; `cwl-image.yml` builds and tests the CWL image |

## Quick start

```bash
conda env create -f environment.yml && conda activate datacube   # or: pip install -e ".[all]"

python -m datacube demo            # a synthetic cube, to see the viewer without data
python -m datacube serve           # then open http://localhost:8000
```

Your own data:

```bash
python -m datacube inspect data/sst.nc                   # variables, axes found, ranges
python -m datacube build data/sst.nc --id sst --variables analysed_sst --bbox=-6,30,37,46 \
    --time 2024-01-01,2024-03-31
python -m datacube serve                                  # http://localhost:8000/?cube=sst
```

Each build adds a cube to the list of the viewer (the *Cube* menu at the top right).
`python -m datacube list` and `python -m datacube remove <id>` manage them.

## What it reads

| Source | Notes |
|---|---|
| NetCDF, HDF5 (local, `http(s)://`, `s3://`...) | CF axes recognised by their attributes (`axis`, `standard_name`, `units`) or names |
| Zarr, GeoZarr (local or remote) | |
| GRIB | needs `cfgrib` |
| GeoTIFF and other rasters, one or many files | needs `rioxarray`; bands become levels, a date in the file name becomes time |
| CSV or Parquet points (lon, lat[, time][, depth], values) | binned onto a grid: `--res`, `--time-freq`, `--z-bins`; a `count` variable says how many points fell in each cell |
| a glob (`"data/*.nc"`) or a list of files | combined along their coordinates (one file per day, per tile...); point tables are concatenated |

Then, whatever the source:

* longitudes are wrapped to -180..180 and sorted; latitudes sorted; irregular steps resampled;
* projected grids (UTM, Lambert...) and curvilinear grids (2-D lon/lat, as in NEMO) are
  resampled to a regular longitude-latitude grid by nearest neighbour (needs `pyproj`);
* depths are made positive downwards, heights and pressures ordered from the surface;
* a cube without depth (or without time) gets a single level (or a single step);
* the cube is reduced to what a browser can hold (`--max-cells`, `--max-levels`, `--max-times`,
  `--max-voxels`; by striding, or by averaging with `--coarsen mean`). `--save cube.nc` also writes
  the standardised cube at full resolution, before that reduction.

Every change made to the data is listed in the *processing notes* of the cube, shown by the viewer.
Colour scales are chosen from the variable names (cmocean: temperature, salinity, chlorophyll on a
log scale, currents and anomalies on a diverging scale...); `--cmap sst=thermal,chl=algae` and
`--log chl` override them. `--path track.csv` draws a track (lon, lat[, time]) over the cube, with the position
at the time shown.

`python -m datacube build --help` lists every option. From Python:

```python
from datacube import build_cube
build_cube("data/sst.nc", "sst", variables=["analysed_sst"], bbox=(-6, 30, 37, 46))
```

## The viewer

See [dashboard/README.md](dashboard/README.md). It needs only a static web server: `python -m
datacube serve` locally, GitHub Pages online.

## Online (GitHub Pages)

`.github/workflows/pages.yml` installs the package, builds the cubes listed in its step *Build the
cubes* (the demo, to begin with), and publishes the viewer. Add your cubes there, from files of the
repository or from URLs. Set *Settings → Pages → Source* to *GitHub Actions* once. A Pages site may
not exceed 1 GB.

## MCP server

`datacube/mcp_server.py` exposes the package to an assistant over MCP (stdio). `.mcp.json` registers
it for Claude Code in this repository; it needs `pip install "mcp>=1.2"` (or `.[mcp]`) in the Python
that runs it.

| Tool | What it does |
|---|---|
| `inspect_source` | variables, axes and ranges of a file, folder or URL |
| `build_cube` | all the options of `python -m datacube build` |
| `build_demo`, `list_cubes`, `remove_cube` | manage the cubes of the viewer |
| `open_viewer` | serves the viewer on 127.0.0.1 and returns its URL |
| `cwl_job` | writes a job file for the CWL tool and returns the `cwltool` command |
| `new_cwl_notebook` | starts a `<name>_for_cwl.ipynb` with the CWL annotations in place |

You can then ask, for example, "make a cube of the temperature of this file over the Bay of Biscay
for March, and open it". Set `DATACUBE_OUT` in `.mcp.json` to write the cubes elsewhere.

## CWL

`build_cube_for_cwl.ipynb` runs the build with its inputs declared as
[ipython2cwl](https://github.com/gfenoy/ipython2cwl/tree/feature/produce-multiple-cwl) annotations.
`cwl/build.sh` turns it, and any other `*_for_cwl.ipynb` notebook at the root, into a CWL tool and
a Docker image. See [cwl/README.md](cwl/README.md).

## Limits

* The cube shown is a reduction of the data (40 million values at most by default): the notes say
  by how much. Keep `--save` for analysis.
* Resampling of projected and curvilinear grids is nearest neighbour, without interpolation.
* A `--bbox` across the antimeridian (west > east) is not supported.
* Variables without the vertical axis of the others are left out of a cube (a note names them):
  build them as a cube of their own.
* The package is named `datacube`, like the Open Data Cube package: do not install both in the same
  environment.

## Origin

This repository started as a fork of the EarthCODE Hackathon 2026 project *Air-sea interactions of
extreme events in Mediterranean Sea* (Medicane Ianos, ESA 4DMED-Sea), by Martin Cornille, Daniele
D'Armiento, Chiara Vallortigara, Christian Marchese and Julius Pfingsten. Its notebooks, data and
results are in the history of this repository, up to commit `c98ec77`.
