# The notebook as a CWL tool

`Earth_Hackathon_2026_FINAL.cwl` runs the project notebook, `Earth_Hackathon_2026_FINAL.ipynb`,
as a [CWL](https://www.commonwl.org/) command-line tool: same code, same results, but with the
storm track and the main parameters given as inputs, so the analysis can be repeated for another
case or on another platform without opening Jupyter.

Nothing is rewritten by hand. The tool is generated from the notebook by
[`jupyter-repo2cwl`](https://ipython2cwl.readthedocs.io/) (ipython2cwl), which

1. builds a Docker image of this repository with [repo2docker](https://repo2docker.readthedocs.io/),
   from `environment.yml`, as Binder would;
2. turns each notebook that carries `CWL...` annotations into a command in that image;
3. writes one CWL `CommandLineTool` per notebook.

The notebook stays the only place where the science is written. After changing it, regenerate
the tool (below).

## What makes the notebook a tool

Two things in `Earth_Hackathon_2026_FINAL.ipynb`:

* in the configuration cell (Section 0), the variables that are inputs are annotated, for
  example `STORM_NAME: "CWLStringInput" = "Ianos"`;
* the last code cell (Section 4) lists the outputs, for example
  `level_maps: "CWLFilePathOutput" = "outputs/*/*_level_maps.nc"`.

The annotations are plain strings, so the notebook runs in Jupyter exactly as before and does
not need ipython2cwl installed.

| Input | Type | Value in the notebook | Meaning |
|---|---|---|---|
| `TRACK_CSV` | File | `data/medicanes/high_res_track/ianos.csv` | Storm track, CSV with `datetime_utc,longitude,latitude[,pressure]` |
| `STORM_NAME` | string | `Ianos` | Name used in titles and file names |
| `CUBE_LEVEL` | string | `"0"` | Resolution of the datacube: `"0"` = 1/24°, `"1"` = 1/6°, `"2"` = 1/3° |
| `DAYS_BEFORE` | int | `5` | Days of data before the first track day |
| `DAYS_AFTER` | int | `7` | Days of data after the last track day |
| `MAX_DEPTH_M` | int | `150` | Deepest level kept (m) |

All inputs are required: ipython2cwl does not carry the notebook's values over as defaults. The
job files in `jobs/` give them.

| Output | File |
|---|---|
| `alongtrack_profiles` | `<storm>_alongtrack_profiles.nc`, profiles along the track |
| `level_maps` | `<storm>_level_maps.nc`, maps around the track at fixed depths |
| `track_pixels` | `<storm>_track_pixels.csv`, grid cells crossed by the storm |
| `influence_by_box` | `<storm>_influence_by_box.csv`, storm-induced change per averaging box |
| `run_config` | `run_config.json`, every parameter of the run |
| `figures_archive` | `<storm>_figures.zip`, all the static figures |

## Run it

Needs Docker and [cwltool](https://github.com/common-workflow-language/cwltool)
(`pip install cwltool`). The image, `ghcr.io/jfarduino/eh26-medicane-notebook:latest`, is pulled
on the first run once the GitHub Action has published it (see [The image](#the-image)); until
then, or to use local changes, build it with `cwl/build.sh`.

```bash
# quick check on the coarsest level of the datacube (about a minute)
cwltool --outdir results/ianos_quick cwl/Earth_Hackathon_2026_FINAL.cwl cwl/jobs/ianos_quick.yml

# the run of the notebook, full resolution (a few minutes, about 6 GB of memory)
cwltool --outdir results/ianos cwl/Earth_Hackathon_2026_FINAL.cwl cwl/jobs/ianos.yml
```

The datacubes are read from the EarthCODE object storage: the tool asks for network access
(`NetworkAccess`, added by `build.sh`).

For another storm, copy a job file and change `TRACK_CSV` and `STORM_NAME`. The track must be in
the format the notebook reads (`datetime_utc,longitude,latitude`); the hourly tracks in
`data/medicanes/low_res_track` use another one (`time,pres,lon,lat`) and need converting first.

## Regenerate it

```bash
python -m venv .venv-cwl && source .venv-cwl/bin/activate    # Python 3.9 to 3.11
pip install ipython2cwl==0.0.4
pip install --upgrade "nbconvert>=7"    # the version ipython2cwl pins no longer installs cleanly

cwl/build.sh
```

`build.sh` runs `jupyter-repo2cwl` on a clean copy of the last commit (commit the notebook first),
without the large result folders. It then makes two changes to the generated file: the image gets
its public name instead of the temporary one repo2docker gives it, and the tool asks for network
access, which the notebook needs to read the datacubes.

## The image

`.github/workflows/cwl-image.yml` runs `cwl/build.sh` on GitHub whenever the notebook,
`environment.yml` or `cwl/` change, runs the quick job as a test, and publishes the image on the
GitHub container registry: `ghcr.io/<repository owner>/eh26-medicane-notebook`, tagged `latest`
from `main` and after the branch otherwise. The generated CWL file is attached to the run.

Two things to know:

* a new package on ghcr.io is private: make it public once, in the owner's *Packages* settings,
  so that the tool can be run without logging in;
* the image name contains the repository owner. The committed tool refers to the fork
  (`jfarduino`); in another repository, regenerate it with
  `IMAGE=ghcr.io/<owner>/eh26-medicane-notebook:latest cwl/build.sh` and commit the result.

## Limits

* `environment.yml` does not pin versions, so each build takes the current ones (Python 3.15
  at the time of writing). The check below was made with that image.
* ipython2cwl 0.0.4 dates from 2020. On current Pythons only the plain annotations work
  (`CWLFilePathInput`, `CWLStringInput`, `CWLIntInput`, `CWLBooleanInput`, `CWLFilePathOutput`);
  optional and list inputs do not, which is why list parameters such as `MAP_DEPTHS_M` stay in
  the notebook.
* Outputs are single files, hence the figures archive.
* The interactive dashboard of Section 3 needs a Jupyter kernel and is skipped in the tool.
* `final_notebooks/ianos_workflow.ipynb` has no annotations and is left out.

## Check

Run with `jobs/ianos.yml`, the tool gives the products already in `outputs/ianos`, written by the
notebook in Jupyter: the two NetCDF files have the same variables and values (maximum difference
0), and the influence table is identical.
