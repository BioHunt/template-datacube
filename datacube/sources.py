"""Open any data source as an xarray Dataset.

Supported, by extension (or with an explicit ``engine``):

* NetCDF / HDF5 (``.nc``, ``.nc4``, ``.cdf``, ``.h5``, ``.hdf5``), local, over HTTP(S) or OPeNDAP;
* Zarr (``.zarr`` or any URL containing ``.zarr``), local, HTTP(S) or S3; ``group`` picks a level
  of a multiscale GeoZarr;
* GRIB (``.grib``, ``.grb``, ``.grib2``), with ``cfgrib`` installed;
* GeoTIFF and other rasters (``.tif``, ``.tiff``, ``.vrt``, ``.jp2``), with ``rioxarray`` installed:
  the bands become the vertical axis, a list or glob of files becomes the time axis (date read
  from each file name);
* tables of points (``.csv``, ``.tsv``, ``.txt``, ``.parquet``): binned onto a regular
  longitude-latitude grid (and time and vertical bins when those columns exist);
* a glob pattern or a list of files of one of the kinds above, combined along their coordinates.
"""
from __future__ import annotations

import glob
import re
from pathlib import Path

import numpy as np
import pandas as pd
import xarray as xr

TABULAR = {".csv", ".tsv", ".txt", ".parquet", ".pq"}
RASTER = {".tif", ".tiff", ".geotiff", ".vrt", ".jp2"}
GRIB = {".grib", ".grb", ".grib2", ".grb2"}
NETCDF = {".nc", ".nc4", ".cdf", ".netcdf", ".h5", ".hdf5", ".he5"}
REMOTE = ("http://", "https://", "s3://", "gs://", "az://")

# column names recognised in tables (lower case)
COLUMNS = {
    "lon": ("lon", "longitude", "long", "lng", "x"),
    "lat": ("lat", "latitude", "y"),
    "time": ("time", "datetime", "date", "datetime_utc", "timestamp", "date_time", "juld"),
    "z": ("depth", "z", "level", "pressure", "pres", "height", "altitude", "alt", "elevation"),
}


def kind_of(src: str) -> str:
    """'zarr', 'table', 'raster', 'grib', 'netcdf' or 'unknown' (OPeNDAP and the like)."""
    s = src.split("?")[0].rstrip("/").lower()
    if s.endswith(".zarr") or ".zarr/" in s:
        return "zarr"
    ext = Path(s).suffix
    if ext == ".gz":
        ext = Path(s[:-3]).suffix
    return ("table" if ext in TABULAR else "raster" if ext in RASTER else "grib" if ext in GRIB
            else "netcdf" if ext in NETCDF else "unknown")


def open_source(src, *, group: str | None = None, engine: str | None = None,
                table: dict | None = None) -> xr.Dataset:
    """Open ``src`` (path, URL, glob pattern or list of paths) lazily as a Dataset.

    ``table`` holds the options of :func:`grid_table` for tabular sources.
    """
    if isinstance(src, (list, tuple)):
        files = [str(s) for s in src]
    elif isinstance(src, Path) or not str(src).startswith(REMOTE) and any(c in str(src) for c in "*?["):
        files = sorted(glob.glob(str(src))) if not isinstance(src, Path) else [str(src)]
        if not files:
            raise FileNotFoundError(f"no file matches {src}")
    else:
        files = [str(src)]

    kind = "zarr" if engine == "zarr" else kind_of(files[0])
    if kind == "raster":
        return open_rasters(files)
    if kind == "table":
        return grid_table(pd.concat([read_table(f) for f in files], ignore_index=True), **(table or {}))
    if len(files) > 1:
        if kind == "zarr":
            return xr.open_mfdataset(files, engine="zarr", combine="by_coords")
        return xr.open_mfdataset(files, combine="by_coords", engine=engine or ("cfgrib" if kind == "grib" else None))

    path = files[0]
    if kind == "zarr":
        return xr.open_zarr(path, group=group, consolidated=None)
    if kind == "grib":
        return xr.open_dataset(path, engine=engine or "cfgrib", chunks={})
    if kind == "netcdf" and path.startswith(REMOTE) and not path.startswith(("http://", "https://")):
        import fsspec                                   # object storage (s3://, gs://...): through a file object
        return xr.open_dataset(fsspec.open(path, mode="rb").open(), engine="h5netcdf", group=group, chunks={})
    if not path.startswith(REMOTE) and not Path(path).exists():
        raise FileNotFoundError(path)
    try:
        return xr.open_dataset(path, engine=engine, group=group, chunks={})
    except Exception:
        if path.startswith(("http://", "https://")) and engine is None and kind == "netcdf":
            import fsspec                               # plain HTTP file (not an OPeNDAP server)
            return xr.open_dataset(fsspec.open(path, mode="rb").open(), engine="h5netcdf", group=group, chunks={})
        raise


# ------------------------------------------------------------------------------------------ rasters
DATE_IN_NAME = re.compile(r"(?<!\d)(\d{4})[-_.]?(\d{2})[-_.]?(\d{2})(?:[T_-]?(\d{2})(\d{2}))?(?!\d)")


def open_rasters(files: list[str]) -> xr.Dataset:
    """GeoTIFFs and other rasters: bands -> ``band`` (vertical axis), files -> ``time``."""
    try:
        import rioxarray  # noqa: F401
    except ImportError as err:
        raise ImportError("rasters need rioxarray: pip install rioxarray") from err
    arrays, times = [], []
    for f in files:
        arrays.append(_open_raster(f))
        m = DATE_IN_NAME.search(Path(f).name)
        times.append(pd.Timestamp(f"{m[1]}-{m[2]}-{m[3]}T{m[4] or '00'}:{m[5] or '00'}") if m else None)
    name = re.sub(r"\W+", "_", Path(files[0]).stem).strip("_") or "value"
    if len(arrays) == 1:
        da = arrays[0]
    else:
        coord = times if all(t is not None for t in times) else np.arange(len(arrays))
        da = xr.concat(arrays, dim=pd.Index(coord, name="time"))
        name = re.sub(r"_?\d{8}.*$", "", name) or name
    return da.rename(name).to_dataset()


def _open_raster(path: str) -> xr.DataArray:
    import rioxarray
    da = rioxarray.open_rasterio(path, chunks={}, masked=True)
    if da.rio.crs is not None and not da.rio.crs.is_geographic:
        da = da.rio.reproject("EPSG:4326")
    da = da.rename({"x": "lon", "y": "lat"})
    da = da.drop_vars([c for c in ("spatial_ref",) if c in da.coords])
    da["band"].attrs.update(long_name="Band", units="")
    return da


# ------------------------------------------------------------------------------------------- tables
def read_table(path: str) -> pd.DataFrame:
    s = path.lower()
    if s.endswith((".parquet", ".pq")):
        return pd.read_parquet(path)
    return pd.read_csv(path, sep=None if s.endswith((".txt",)) else "\t" if s.endswith((".tsv", ".tsv.gz")) else ",",
                       engine="python" if s.endswith(".txt") else "c")


def find_column(df: pd.DataFrame, role: str, given: str | None = None) -> str | None:
    if given:
        if given not in df.columns:
            raise KeyError(f"column {given!r} not in the table ({', '.join(map(str, df.columns))})")
        return given
    cols = {str(c).lower().strip(): c for c in df.columns}
    return next((cols[n] for n in COLUMNS[role] if n in cols), None)


def _time_step(span: pd.Timedelta, max_steps: int) -> str:
    for freq, size in (("h", pd.Timedelta("1h")), ("D", pd.Timedelta("1D")), ("W", pd.Timedelta("7D")),
                       ("MS", pd.Timedelta("31D")), ("YS", pd.Timedelta("366D"))):
        if span / size <= max_steps:
            return freq
    return "YS"


def grid_table(df: pd.DataFrame, *, res: float | None = None, time_freq: str | None = None,
               z_bins: int | list | None = None, lon: str | None = None, lat: str | None = None,
               time: str | None = None, z: str | None = None, values: list[str] | None = None,
               max_cells: int = 200, max_steps: int = 60) -> xr.Dataset:
    """Bin a table of points onto a regular grid (mean of each cell); ``count`` holds the number of points.

    res        grid step in degrees (default: about ``max_cells`` cells on the longer side)
    time_freq  pandas frequency of the time bins ("h", "D", "W", "MS", ...; default: at most ``max_steps``)
    z_bins     number of vertical bins, or their edges (default: the distinct values if few, else 30 bins)
    """
    cx, cy = find_column(df, "lon", lon), find_column(df, "lat", lat)
    if cx is None or cy is None:
        raise KeyError(f"no longitude/latitude columns among {', '.join(map(str, df.columns))}: "
                       "name them with lon= and lat=")
    ct, cz = find_column(df, "time", time), find_column(df, "z", z)
    keys = {cx, cy, ct, cz} - {None}
    if values is None:
        values = [c for c in df.columns if c not in keys and pd.api.types.is_numeric_dtype(df[c])]
    df = df[[c for c in [cx, cy, ct, cz, *values] if c is not None]].copy()
    df[cx] = pd.to_numeric(df[cx], errors="coerce")
    df[cy] = pd.to_numeric(df[cy], errors="coerce")
    df = df.dropna(subset=[cx, cy])
    df[cx] = (df[cx] + 180) % 360 - 180
    if df.empty:
        raise ValueError("the table has no valid longitude/latitude")

    w, e, s, n = df[cx].min(), df[cx].max(), df[cy].min(), df[cy].max()
    if res is None:
        res = max(e - w, n - s, 1e-3) / max_cells
        res = float(f"{res:.1g}")                       # round step: 0.05, 0.2, 1, ...
    lon0, lat0 = np.floor(w / res) * res, np.floor(s / res) * res
    ix = np.floor((df[cx].values - lon0) / res).astype(int)
    iy = np.floor((df[cy].values - lat0) / res).astype(int)
    nx, ny = ix.max() + 1, iy.max() + 1

    if ct is not None:
        tt = pd.to_datetime(df[ct], utc=True, errors="coerce").dt.tz_localize(None)
        ok = tt.notna().values
        freq = time_freq or _time_step(tt.max() - tt.min(), max_steps)
        tb = tt.dt.floor(freq) if freq in ("h", "D") else tt.dt.to_period(freq[0]).dt.start_time
        tcoord = pd.DatetimeIndex(sorted(tb[ok].unique()))
        it = np.where(ok, tcoord.get_indexer(tb), -1)
    else:
        tcoord, it, ok = None, np.zeros(len(df), int), np.ones(len(df), bool)

    if cz is not None:
        zv = pd.to_numeric(df[cz], errors="coerce").values
        uniq = np.unique(zv[np.isfinite(zv)])
        if z_bins is None and uniq.size <= 60:
            zcoord, iz = uniq, np.searchsorted(uniq, zv)
        else:
            edges = np.asarray(z_bins, float) if isinstance(z_bins, (list, tuple, np.ndarray)) else \
                np.linspace(uniq.min(), uniq.max(), int(z_bins or 30) + 1)
            zcoord = (edges[:-1] + edges[1:]) / 2
            iz = np.clip(np.searchsorted(edges, zv, side="right") - 1, 0, zcoord.size - 1)
        ok = ok & np.isfinite(zv)
    else:
        zcoord, iz = None, np.zeros(len(df), int)

    nt, nz = (tcoord.size if tcoord is not None else 1), (zcoord.size if zcoord is not None else 1)
    flat = np.ravel_multi_index((it[ok], iz[ok], iy[ok], ix[ok]), (nt, nz, ny, nx))
    count = np.bincount(flat, minlength=nt * nz * ny * nx).reshape(nt, nz, ny, nx)
    dims = ("time", "z", "lat", "lon")
    coords = {"lon": ("lon", lon0 + (np.arange(nx) + 0.5) * res, {"units": "degrees_east"}),
              "lat": ("lat", lat0 + (np.arange(ny) + 0.5) * res, {"units": "degrees_north"})}
    if tcoord is not None:
        coords["time"] = ("time", tcoord.values)
    if zcoord is not None:
        coords["z"] = ("z", zcoord, {"long_name": str(cz), "positive": "down" if str(cz).lower() in ("depth", "pressure", "pres") else "up"})
    out = {}
    for v in values:
        x = pd.to_numeric(df[v], errors="coerce").values[ok]
        good = np.isfinite(x)
        total = np.bincount(flat[good], weights=x[good], minlength=count.size).reshape(count.shape)
        npts = np.bincount(flat[good], minlength=count.size).reshape(count.shape)
        with np.errstate(invalid="ignore", divide="ignore"):
            out[str(v)] = (dims, np.where(npts > 0, total / npts, np.nan).astype("float32"))
    out["count"] = (dims, np.where(count > 0, count, np.nan).astype("float32"), {"long_name": "Number of points", "units": ""})
    ds = xr.Dataset(out, coords=coords)
    if tcoord is None:
        ds = ds.squeeze("time", drop=True)
    if zcoord is None:
        ds = ds.squeeze("z", drop=True)
    ds.attrs["datacube_gridding"] = f"points binned on a {res} degree grid" + (f", time bins {freq}" if ct else "")
    return ds


def read_path(path: str, name: str | None = None) -> dict:
    """A track (storm, ship, glider...) from a table with longitude, latitude and optionally time columns."""
    df = read_table(str(path))
    cx, cy, ct = find_column(df, "lon"), find_column(df, "lat"), find_column(df, "time")
    if cx is None or cy is None:
        raise KeyError(f"{path}: no longitude/latitude columns")
    df = df.dropna(subset=[cx, cy])
    out = {"name": name or Path(str(path)).stem, "lon": [round(float(x), 5) for x in (df[cx] + 180) % 360 - 180],
           "lat": [round(float(y), 5) for y in df[cy]], "t": None}
    if ct is not None:
        tt = pd.to_datetime(df[ct], utc=True, errors="coerce").dt.tz_localize(None)
        if tt.notna().all():
            out["t"] = [t.strftime("%Y-%m-%dT%H:%M:%SZ") for t in tt]
    return out
