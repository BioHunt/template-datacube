# CWL tools from the notebooks

The notebooks of the root whose name ends in `_for_cwl.ipynb` become [CWL](https://www.commonwl.org/)
tools: the same code, run in a Docker image, with the inputs and outputs declared in the notebook.
One is provided:

| Notebook | Tool | What it does |
|---|---|---|
| `build_cube_for_cwl.ipynb` | `build_cube_for_cwl.cwl` | any data source (a file, or a URL the container reads) → `cubes/` (the files of the viewer) and `cube.nc` (the standardised cube at full resolution). Without a source, the synthetic demo cube |

The CWL is not written by hand. [`jupyter-repo2cwl`](https://github.com/gfenoy/ipython2cwl/tree/feature/produce-multiple-cwl)
(ipython2cwl), the method of [GeoLabs/KindGrove](https://github.com/GeoLabs/KindGrove/tree/feature/step-notebooks):

1. builds a Docker image with [repo2docker](https://repo2docker.readthedocs.io/), from
   `environment.yml`, as Binder would; `postBuild` then installs the `datacube` package into it;
2. turns each notebook it is given that carries `CWL...` annotations into a command in that image
   and a CWL `CommandLineTool`;
3. chains step notebooks (`steps/`) into a CWL `Workflow` when a `workflow.yml` at the root says
   how. There is none today.

## Inputs and outputs of the datacube tool

| Input | Type | |
|---|---|---|
| `SOURCE_FILE` | File, optional | NetCDF, GRIB, GeoTIFF, CSV/Parquet points... staged into the container |
| `SOURCE_URL` | string, optional | or a URL: `https://`, `s3://`, a Zarr store... |
| `CUBE_ID` | string | id of the cube in the viewer |
| `TITLE` | string, optional | |
| `VARIABLES` | string, optional | `thetao,so`; default: every numeric variable |
| `BBOX` | string, optional | `west,south,east,north` in degrees |
| `TIME_RANGE` | string, optional | `2024-01-01,2024-03-31` |
| `Z_RANGE` | string, optional | `0,200` |
| `MAX_CELLS`, `MAX_TIMES` | int | size of the cube in the browser (500, 366) |

| Output | |
|---|---|
| `cubes_dir` | `cubes/`: copy its content into `dashboard/cubes/`, or `python -m datacube --out results/cubes serve` |
| `cube_file` | `cube.nc` |

## Run it

Needs Docker and [cwltool](https://github.com/common-workflow-language/cwltool) (`pip install
cwltool`), and the CWL file: build it (below) or take it from a GitHub Release of the repository.

```bash
cwltool --outdir results cwl/build_cube_for_cwl.cwl cwl/jobs/demo.yml           # the demo, no data
cwltool --outdir results cwl/build_cube_for_cwl.cwl cwl/jobs/example_file.yml   # edit it first
```

The MCP tool `cwl_job` writes such a job file for a source and returns the command.

## Make another tool

1. Copy `build_cube_for_cwl.ipynb` or ask the MCP tool `new_cwl_notebook` for a skeleton, and save it
   at the root as `<name>_for_cwl.ipynb`.
2. Declare its inputs and outputs as annotated variables, with the annotation as a string:
   `"CWLStringInput"`, `"CWLIntInput"`, `"CWLFloatInput"`, `"CWLBooleanInput"`, `"CWLFilePathInput"`,
   `"Optional[...]"` around any of them, `"CWLFilePathOutput"`, `"CWLDirectoryPathOutput"`. The value
   assigned is the default.
3. Add the packages it needs to `environment.yml`, commit, and build. It becomes
   `cwl/<name>_for_cwl.cwl`.

## Build the image and the CWL files

```bash
git commit -am "..."              # the build works from the last commit

python -m venv .venv-cwl && source .venv-cwl/bin/activate
pip install "git+https://github.com/gfenoy/ipython2cwl.git@feature/produce-multiple-cwl"
cwl/build.sh                      # image + CWL files of this folder
```

`build.sh` gives `jupyter-repo2cwl` only the `*_for_cwl.ipynb` notebooks of the root, `steps/` and
`cwl/` if they exist, the package (`datacube/`, `pyproject.toml`, `postBuild`), `workflow.yml` if
any, `environment.yml` and `LICENSE`: the data and results of the repository stay out of the image.
`SKIP_BUILD=1 cwl/build.sh` only rewrites the CWL files. Without `IMAGE=...`, the image is the one
named in `images.txt` (written by the last build), else `template-datacube:dev`.

## The image on GitHub

`.github/workflows/cwl-image.yml` runs `cwl/build.sh` on GitHub, then runs the datacube tool on
`jobs/demo.yml` as a test. Only a release publishes the image:

* on a push to `main` or to a `feature/cwl-*` branch, and on a manual run, the image is built and
  tested, and nothing is published;
* on a tag `vX.Y.Z` (or a release published on GitHub with a new tag), the image is published as
  `ghcr.io/<repository owner>/template-datacube:vX.Y.Z`, and as `latest` unless it is a
  pre-release (`v1.1.0-rc1`). The CWL files of the same run name that exact tag and are attached
  to the GitHub Release.

```bash
git tag v0.1.0 && git push origin v0.1.0
```

To have the committed files name the image of a version, write it into them before tagging:
`IMAGE=ghcr.io/<owner>/template-datacube:v0.2.0 SKIP_BUILD=1 cwl/build.sh`, then commit and tag.
A new package on ghcr.io is private: make it public once in the owner's *Packages* settings.

## Not tested yet

The notebook runs as a script (checked on the demo and on a NetCDF with a bbox and a period), but
the image and the CWL files have not been built since the notebook was made generic: the first run
of `cwl-image.yml`, or `cwl/build.sh` on a machine with Docker, is the test. Points to watch:
that repo2docker runs `postBuild` (it installs the package), and that ipython2cwl accepts
`Optional[CWLFilePathInput]`.
