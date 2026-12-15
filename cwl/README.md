# The notebook as a CWL workflow

The files of this folder run the project notebook, `Earth_Hackathon_2026_FINAL_for_cwl.ipynb`, as
[CWL](https://www.commonwl.org/): same code, same results, but with the storm track and the main
parameters given as inputs, so the analysis can be repeated for another case or on another
platform without opening Jupyter.

| File | What it runs |
|---|---|
| `medicane-ocean-response.cwl` | The workflow: `extract`, `figures`, then `export_stac`, one tool per step notebook. Its result is one STAC Catalog |
| `steps_01_extract.cwl`, `steps_02_figures.cwl`, `steps_03_export_stac.cwl` | Each step on its own |
| `steps_01_extract_geozarr.cwl` | The `extract` step writing one GeoZarr store (Zarr v3) instead of NetCDF files. Not in the workflow |
| `list_figures.cwl` | Written by hand: turns the folder of figures into a list of files between `figures` and `export_stac` |
| `Earth_Hackathon_2026_FINAL_for_cwl.cwl` | The whole notebook as a single tool |

Nothing is rewritten by hand. The CWL is generated from the notebooks by
[`jupyter-repo2cwl`](https://github.com/gfenoy/ipython2cwl/tree/feature/produce-multiple-cwl)
(ipython2cwl), the method of [GeoLabs/KindGrove](https://github.com/GeoLabs/KindGrove/tree/feature/step-notebooks).
It

1. builds a Docker image with [repo2docker](https://repo2docker.readthedocs.io/), from
   `environment.yml`, as Binder would;
2. turns each notebook it is given that carries `CWL...` annotations into a command in that image
   and a CWL `CommandLineTool`;
3. chains the step notebooks into a CWL `Workflow`, as `workflow.yml` (at the root) says.

## Which notebooks become tools

As in KindGrove, the name says it: `cwl/build.sh` gives `jupyter-repo2cwl` only

* the notebooks of the root whose name ends in `_for_cwl.ipynb`, today
  `Earth_Hackathon_2026_FINAL_for_cwl.ipynb`;
* the step notebooks, all of `steps/`;
* `cwl/` (the CWL written by hand), `workflow.yml`, `environment.yml` and `LICENSE`.

Each of these notebooks that carries `CWL...` annotations becomes a tool, named after its path
(`steps/01_extract.ipynb` gives `steps_01_extract.cwl`). The other notebooks
(`final_notebooks/`), the data and the results stay out of the image. To make another notebook of
the root a tool, annotate it and name it `<name>_for_cwl.ipynb`.

## From the notebook to the steps

`Earth_Hackathon_2026_FINAL_for_cwl.ipynb` stays the only place where the analysis is written. Two
things in it make it a tool:

* in the configuration cell (Section 0), the variables that are inputs are annotated, for example
  `DAYS_BEFORE: "Optional[CWLIntInput]" = 5`, and the needs of the tool are declared (network
  access, memory);
* the last code cell (Section 4) lists the outputs, for example
  `level_maps: "CWLFilePathOutput" = "outputs/*/*_level_maps.nc"`.

The annotations are plain strings, so the notebook runs in Jupyter exactly as before and does not
need ipython2cwl installed.

The step notebooks of `steps/` are cut from it by `cwl/make_steps.py`: its cells, copied unchanged,
plus a few marked cells (title, outputs of the step, and the reading of the products at the start
of the second step).

| Step | Notebook | Cells of the final notebook | Writes |
|---|---|---|---|
| `extract` | `steps/01_extract.ipynb` | Sections 0 and 1 | profiles, maps, track, track pixels, configuration |
| `figures` | `steps/02_figures.ipynb` | Section 0, then Section 2 | figures, influence table |
| `export_stac` | `steps/03_export_stac.ipynb` | none: written in `steps/` | STAC Catalog of all the products |
| (none) | `steps/01_extract_geozarr.ipynb` | Sections 0 and 1, edited by hand | one GeoZarr store, track, track pixels, configuration |

Do not edit the first two step notebooks: edit the final notebook, then run
`python cwl/make_steps.py`. `03_export_stac.ipynb` has no counterpart in the final notebook and is
edited directly.

`01_extract_geozarr.ipynb` is a variant of `01_extract.ipynb` that writes every product into one
Zarr v3 store, `<storm>_geozarr.zarr`, instead of the NetCDF files: groups `alongtrack_profiles`,
`level_maps` (with the GeoZarr `proj` and `spatial` conventions) and `water_mask`. It is a tool of
its own, `steps_01_extract_geozarr.cwl`, with the inputs of `extract`, and is not in the workflow.
It is edited directly: `make_steps.py` does not write it, so a change to Sections 0 or 1 of the
final notebook has to be copied into it by hand.

## The result: a STAC Catalog

The workflow returns a single output, `stac`: a self-contained [STAC](https://stacspec.org/)
Catalog, the form in which an OGC Application Package (Best Practice 20-089) returns its results,
written by the `export_stac` step as in
[GeoLabs/KindGrove](https://github.com/GeoLabs/KindGrove/tree/feature/step-notebooks).

```
stac/
  catalog.json                          Catalog `medicane-ocean-response`
  <storm>-ocean-response/
    <storm>-ocean-response.json         the Item
    <storm>_alongtrack_profiles.nc ...  a copy of every product
```

The Item covers the area of the level maps and the days of data around the storm
(`start_datetime`, `end_datetime`), carries the main parameters of the run as properties and
links to the two source datacubes (`derived_from`). Its assets are the products listed below:
`alongtrack_profiles`, `level_maps`, `track_clean`, `track_pixels`, `influence_by_box`,
`run_config`, `track_quicklook`, and one `figure_<name>` per figure.

ipython2cwl has file inputs but no folder input, so `list_figures` (`cwl/list_figures.cwl`, plain
CWL, in an `alpine` image) turns the `figures` folder into the list of files that `export_stac`
takes.

## Inputs and outputs

| Input | Type | Default | Meaning |
|---|---|---|---|
| `TRACK_CSV` | File | required | Storm track, CSV with `datetime_utc,longitude,latitude[,pressure]` |
| `STORM_NAME` | string | required | Name used in titles and file names |
| `CUBE_LEVEL` | string | `"0"` | Resolution of the datacube: `"0"` = 1/24°, `"1"` = 1/6°, `"2"` = 1/3° |
| `DAYS_BEFORE` | int | `5` | Days of data before the first track day |
| `DAYS_AFTER` | int | `7` | Days of data after the last track day |
| `MAX_DEPTH_M` | int | `150` | Deepest level kept (m) |
| `PASSING_DAY_RULE` | string | `calendar_day` | Daily field taken as the day of passage: `calendar_day`, `nearest` or `next_day` |
| `DASK_NUM_WORKERS` | int | `16` | Threads for the parallel download |

The defaults are the values written in the notebook. The other parameters of the configuration
cell (lists of depths, of averaging boxes, of variables) stay in the notebook.

The outputs of the steps and of the single tool. In the workflow they are the assets of the Item
of the `stac` output.

| Output | Content |
|---|---|
| `alongtrack_profiles` | `<storm>_alongtrack_profiles.nc`, profiles and diagnostics along the track |
| `level_maps` | `<storm>_level_maps.nc`, maps around the track at fixed depths |
| `track_clean` | `<storm>_track_clean.csv`, the input track, cleaned |
| `track_pixels` | `<storm>_track_pixels.csv`, grid cells crossed by the storm |
| `run_config` | `run_config.json`, every parameter of the run |
| `track_quicklook` | `00_track_pixels.png`, map of the track and its pixels (workflow and `extract` step only; in `figures` for the single tool) |
| `influence_by_box` | `<storm>_influence_by_box.csv`, storm-induced change per averaging box |
| `figures` | folder of all the static figures (PNG, PDF) |
| `stac_catalog` | the STAC Catalog (`export_stac` step; `stac` for the workflow) |
| `geozarr_store` | `<storm>_geozarr.zarr`, folder of the Zarr v3 store (`steps_01_extract_geozarr.cwl` only, which also gives `track_clean`, `track_pixels`, `run_config` and `track_quicklook`) |

## Resources

Each tool states what it needs, so that a platform can reserve it. The maximum (`coresMax`, `ramMax`)
is always the same as the minimum (`coresMin`, `ramMin`): a platform gives exactly that. The values come from one run
on Ianos at full resolution (856 track pixels, 17 days), with `docker stats` sampled every two
seconds, plus a margin.

| Tool | Measured peak memory | Measured CPU | `ramMin` = `ramMax` (MiB) | `coresMin` = `coresMax` | Network |
|---|---|---|---|---|---|
| `extract` | 2.5 GB | mostly waiting for downloads, up to 1.8 cores | 4096 | 2 | yes |
| `extract`, GeoZarr variant | 2.9 GB | mostly waiting for downloads, up to 1.3 cores | 4096 | 2 | yes |
| `figures` | 1.4 GB | one core | 2048 | 1 | no |
| `list_figures` | not measured | | 512 | 1 | no |
| `export_stac` | too short to measure | | 1024 | 1 | no |
| whole notebook | 2.7 GB | up to 1.7 cores | 4096 | 2 | yes |

The needs of the whole notebook are in its configuration cell; those of `extract` and `figures`
are set in `cwl/make_steps.py`, those of `export_stac` and of the GeoZarr variant in their
notebooks. Memory grows with the number
of track pixels and of days: a storm longer than Ianos may need more, and a platform that enforces
`ramMax` would then stop the tool. Raise both values in that case.

## Run it

Needs Docker and [cwltool](https://github.com/common-workflow-language/cwltool)
(`pip install cwltool`).

The simplest is to take the CWL of a version from its GitHub Release, where the GitHub Action
attaches it with the exact tag of the image it published (see [The image](#the-image)). The image
is pulled on the first run and nothing has to be built:

```bash
version=v1.0.0                    # a release of the repository
cwltool --outdir results/ianos \
    "https://github.com/JFarduino/eh26_mediterreanean-code/releases/download/$version/medicane-ocean-response.cwl#medicane-ocean-response" \
    cwl/jobs/ianos.yml
```

The files of this folder name the image of the version written in `images.txt`. To use local
changes, commit them and build the image with `cwl/build.sh`.

```bash
# quick check on the coarsest level of the datacube (about a minute)
cwltool --outdir results/ianos_quick \
    "cwl/medicane-ocean-response.cwl#medicane-ocean-response" cwl/jobs/ianos_quick.yml

# the run of the notebook, full resolution (a few minutes, up to 4 GB of memory)
cwltool --outdir results/ianos \
    "cwl/medicane-ocean-response.cwl#medicane-ocean-response" cwl/jobs/ianos.yml

# the same with the whole notebook as one tool
cwltool --outdir results/ianos cwl/Earth_Hackathon_2026_FINAL_for_cwl.cwl cwl/jobs/ianos.yml

# the extract step alone, writing one GeoZarr store
cwltool --outdir results/ianos_geozarr cwl/steps_01_extract_geozarr.cwl cwl/jobs/ianos.yml
```

For another storm, copy a job file and change `TRACK_CSV` and `STORM_NAME`. The track must be in
the format the notebook reads (`datetime_utc,longitude,latitude`); the hourly tracks in
`data/medicanes/low_res_track` use another one (`time,pres,lon,lat`) and need converting first.

## Regenerate it

After changing the final notebook, `environment.yml` or `workflow.yml`:

```bash
python cwl/make_steps.py          # step notebooks from the final notebook
git commit -am "..."              # the build works from the last commit

python -m venv .venv-cwl && source .venv-cwl/bin/activate
pip install "git+https://github.com/gfenoy/ipython2cwl.git@feature/produce-multiple-cwl"
cwl/build.sh                      # image + CWL files of this folder
```

`build.sh` runs `jupyter-repo2cwl` on the last commit, given only what
[Which notebooks become tools](#which-notebooks-become-tools) lists.
`SKIP_BUILD=1 cwl/build.sh` only rewrites the CWL files.

## The image

`.github/workflows/cwl-image.yml` runs `cwl/build.sh` on GitHub, then runs the workflow and the
GeoZarr step on the quick job as a test. Only a release publishes the image:

* on a push to `main` or to a `feature/cwl-*` branch, and on a manual run, the image is built
  and tested, and nothing is published;
* on a release, the image is published on the GitHub container registry under the version, as
  `ghcr.io/<repository owner>/eh26-medicane-notebook:v1.0.0`, and as `latest` unless it is a
  pre-release (`v1.1.0-rc1`). The CWL files of the same run name that exact tag, not `latest`;
  they are attached to the GitHub Release. Use these to run, cite or archive a version.

To make a release, push a tag, or publish a release on GitHub with a new tag:

```bash
git tag v1.0.0 && git push origin v1.0.0
```

The Action creates the GitHub Release if it does not exist yet; when it was published on GitHub
first, its notes are kept and the files are added to it. The same files are attached to every run
as an artifact.

Because the tag of the image is the version, the files committed here can name the image of the
release they belong to. Before tagging a new version, write it into them, then commit and tag:

```bash
IMAGE=ghcr.io/jfarduino/eh26-medicane-notebook:v1.1.0 SKIP_BUILD=1 cwl/build.sh
git add cwl && git commit -m "Name the image of v1.1.0" && git tag v1.1.0 && git push origin main v1.1.0
```

If that was forgotten, the files attached to the release are right anyway; copy them into `cwl/`
and commit (`gh release download v1.1.0 --dir cwl --pattern '*.cwl' --pattern images.txt --clobber`).

Three things to know:

* the images published before this scheme are tagged with a commit SHA, and the CWL of the
  branches `cwl-published-<sha>` name them. Nothing updates them any more; `7203c53...` and
  `5117d02...` only run for the user id 1001 (`Permission denied` for anyone else);
* a new package on ghcr.io is private: make it public once, in the owner's *Packages* settings,
  so that the workflow can be run without logging in;
* the image name contains the repository owner. The committed files refer to the fork
  (`jfarduino`); in another repository, regenerate them with
  `IMAGE=ghcr.io/<owner>/eh26-medicane-notebook:<version> SKIP_BUILD=1 cwl/build.sh` and
  commit.

## Limits

* `environment.yml` does not pin versions, so each build takes the current ones (Python 3.15 at
  the time of writing). The check below was made with such an image.
* The interactive dashboard of Section 3 needs a Jupyter kernel and is skipped in the tools.
* The notebooks of `final_notebooks/` are not `*_for_cwl.ipynb` and are left out.
* `extract` and `figures` both declare the inputs of the configuration cell, so `figures` also
  takes the track although it does not use it.
* The single tool, `Earth_Hackathon_2026_FINAL_for_cwl.cwl`, returns the products as separate
  outputs, not as a STAC Catalog.

## Check

Run with `jobs/ianos.yml`, the workflow gives, as assets of the STAC Item, the products already
in `outputs/ianos`, written by the notebook in Jupyter: the two NetCDF files have the same variables and values (maximum
difference 0), and the influence table is identical.
