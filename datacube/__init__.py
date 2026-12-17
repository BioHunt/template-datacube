"""datacube - turn any gridded or point data into a datacube and into the files of the web viewer.

    from datacube import build_cube
    build_cube("sst.nc", "sst", variables=["analysed_sst"], bbox=(-6, 30, 37, 46))

The same steps one by one: open_source -> standardise -> subset -> fit_budget -> export_cube
(and save_cube for the cube itself). The command line is ``python -m datacube --help``.
"""
from __future__ import annotations

from pathlib import Path

from .export import export_cube, list_cubes, remove_cube, save_cube
from .sources import open_source, read_path
from .standardise import describe, detect_axes, fit_budget, standardise, subset

__all__ = ["build_cube", "build_demo", "describe", "detect_axes", "export_cube", "fit_budget", "inspect",
           "list_cubes", "open_source", "read_path", "remove_cube", "save_cube", "standardise", "subset",
           "DEFAULT_OUT"]

ROOT = Path(__file__).resolve().parent.parent
# the viewer of this repository reads its cubes from dashboard/cubes/
DEFAULT_OUT = ROOT / "dashboard" / "cubes" if (ROOT / "dashboard" / "index.html").exists() else Path("cubes")


def inspect(source, *, group=None, engine=None, table=None, **axes) -> dict:
    """What a source holds: dimensions, detected axes, coordinate ranges, variables."""
    return describe(open_source(source, group=group, engine=engine, table=table), **axes)


def build_cube(source, cube_id: str, *, title: str | None = None, description: str | None = None,
               variables: list[str] | None = None, bbox=None, time=None, z=None,
               lon_dim: str | None = None, lat_dim: str | None = None, time_dim: str | None = None,
               z_dim: str | None = None, crs: str | None = None, group: str | None = None,
               engine: str | None = None, table: dict | None = None,
               max_cells: int = 500, max_levels: int = 100, max_times: int = 366, max_voxels: int = 40_000_000,
               coarsen: str = "stride", log: list[str] | None = None, cmaps: dict | None = None,
               paths: list | None = None, save: str | Path | None = None, out: str | Path | None = None,
               make_default: bool = False) -> dict:
    """Source -> standard cube -> viewer files in ``out/cube_id`` (and the cube itself in ``save``).

    source      path, URL, glob or list of files (NetCDF, Zarr, GRIB, GeoTIFF, CSV/Parquet points)
    variables   variables to keep (default: every numeric variable on the grid)
    bbox        (west, south, east, north) in degrees; time = (start, end); z = (min, max)
    *_dim       dimension names, when they are not recognised
    crs         CRS of a projected grid without CRS metadata, e.g. "EPSG:32631"
    max_*       size of the cube shown in the browser (see fit_budget)
    paths       tracks drawn over the cube: CSV files (lon, lat[, time]) or dicts {name, lon, lat, t}
    save        also write the standardised cube, full precision (.nc or .zarr)
    Returns a summary: id, folder, shape, variables, size, and the notes on what was changed.
    """
    notes: list[str] = []
    ds = open_source(source, group=group, engine=engine, table=table)
    if "datacube_gridding" in ds.attrs:
        notes.append(ds.attrs["datacube_gridding"])
    ds = standardise(ds, variables=variables, lon=lon_dim, lat=lat_dim, time=time_dim, z=z_dim, crs=crs, notes=notes)
    ds = subset(ds, bbox=bbox, time=time, z=z, notes=notes)
    if save:
        save_cube(ds, Path(save))
        notes.append(f"cube saved to {save}")
    ds = fit_budget(ds, max_cells=max_cells, max_levels=max_levels, max_times=max_times,
                    max_voxels=max_voxels, coarsen=coarsen, notes=notes)
    tracks = [read_path(p) if isinstance(p, (str, Path)) else p for p in (paths or [])]
    src = source if isinstance(source, (str, Path)) else f"{len(source)} files"
    summary = export_cube(ds, Path(out) if out else DEFAULT_OUT, cube_id, title=title, description=description,
                          source=str(src), log=log, cmaps=cmaps, paths=tracks, notes=notes, make_default=make_default)
    if save:
        summary["saved"] = str(save)
    return summary


def build_demo(cube_id: str = "demo", out: str | Path | None = None) -> dict:
    """The synthetic demo cube (see datacube.demo), shown first by the viewer."""
    from .demo import demo_dataset

    ds, path = demo_dataset()
    notes: list[str] = []
    ds = standardise(ds, notes=notes)
    return export_cube(ds, Path(out) if out else DEFAULT_OUT, cube_id, paths=[path], notes=notes, make_default=True)
