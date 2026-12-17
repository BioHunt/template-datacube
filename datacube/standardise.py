"""Bring any gridded Dataset to the cube layout of this repository: dims (time, z, lat, lon).

* the axes are recognised from CF attributes (``axis``, ``standard_name``, ``units``), the data type
  (dates) and usual names; any of them can be given by hand;
* longitudes go to [-180, 180), latitudes ascending, both regular (resampled to the nearest cell if
  they are not);
* projected grids (x/y in metres, with a CRS) and curvilinear grids (2-D longitude and latitude) are
  resampled to a regular longitude-latitude grid, nearest neighbour;
* the vertical axis is ordered top first: depths and pressures ascending, heights descending;
  negative depths become positive;
* a missing time or vertical axis becomes an axis of length 1 (flagged in its attributes);
* other dimensions (ensemble member, bounds...) are reduced to their first index.
"""
from __future__ import annotations

import numpy as np
import pandas as pd
import xarray as xr

ROLES = ("time", "z", "lat", "lon")
NAMES = {
    "lon": ("lon", "longitude", "long", "lng", "nav_lon", "glamt", "xlon", "x"),
    "lat": ("lat", "latitude", "nav_lat", "gphit", "ylat", "y"),
    "time": ("time", "valid_time", "time_counter", "date", "datetime", "times", "t"),
    "z": ("depth", "deptht", "depthu", "depthv", "depthw", "lev", "level", "levels", "olevel", "plev",
          "pressure", "pressure_level", "isobaricinhpa", "isobaric", "height", "altitude", "alt",
          "elevation", "z", "zlev", "nz", "sigma", "band", "bands", "wavelength"),
}
STANDARD_NAMES = {
    "longitude": "lon", "grid_longitude": "lon", "latitude": "lat", "grid_latitude": "lat",
    "projection_x_coordinate": "x", "projection_y_coordinate": "y", "time": "time",
    "depth": "z", "height": "z", "altitude": "z", "air_pressure": "z", "model_level_number": "z",
    "ocean_sigma_coordinate": "z", "atmosphere_hybrid_sigma_pressure_coordinate": "z",
}
PRESSURE_UNITS = {"pa", "hpa", "mbar", "millibar", "millibars", "bar", "kpa", "dbar", "decibar"}


def _lower(x) -> str:
    return str(x).lower().strip()


def _role(name: str, coord: xr.DataArray | None) -> str | None:
    """Role of a dimension: lon, lat, x, y (projected), time, z or None."""
    if coord is not None:
        a = {k: _lower(v) for k, v in coord.attrs.items() if isinstance(v, str)}
        units = a.get("units", "")
        if np.issubdtype(coord.dtype, np.datetime64) or coord.dtype == object and coord.size and \
                hasattr(coord.values.flat[0], "calendar"):
            return "time"
        if units.startswith(("degrees_east", "degree_east", "degrees_e", "degree_e")):
            return "lon"
        if units.startswith(("degrees_north", "degree_north", "degrees_n", "degree_n")):
            return "lat"
        if a.get("standard_name") in STANDARD_NAMES:
            return STANDARD_NAMES[a["standard_name"]]
        axis = a.get("axis", "")
        if axis in ("x", "y"):
            return ({"x": "lon", "y": "lat"}[axis] if units.startswith("deg") or not units else axis)
        if axis == "z":
            return "z"
        if axis == "t":
            return "time"
        if " since " in units:
            return "time"
    n = _lower(name)
    if n in ("x", "y") and coord is None:
        return n                                         # grid index without coordinates (curvilinear grids)
    for role in ("time", "lon", "lat", "z"):
        if n in NAMES[role]:
            if role in ("lon", "lat") and n in ("x", "y"):
                u = _lower(coord.attrs.get("units", ""))
                v = np.asarray(coord.values, float) if np.issubdtype(coord.dtype, np.number) else np.array([])
                if u in ("m", "km", "metre", "meter", "metres", "meters") or v.size and \
                        (np.nanmax(np.abs(v)) > (360 if role == "lon" else 90)):
                    return n                             # projected x / y
            return role
    return None


def detect_axes(ds: xr.Dataset, **given: str | None) -> dict:
    """{role: dim} for the roles found; ``given`` (lon=, lat=, time=, z=) overrides the detection.

    Also returns, under "grid", one of "regular", "projected" (x/y dims) or "curvilinear"
    (2-D lon/lat coordinates on two dims, given under "lon2d" / "lat2d").
    """
    out: dict = {}
    for role, dim in given.items():
        if dim:
            if dim not in ds.dims:
                raise KeyError(f"{dim!r} is not a dimension ({', '.join(map(str, ds.dims))})")
            out[role] = dim
    taken = set(out.values())
    for dim in ds.dims:
        if dim in taken:
            continue
        role = _role(dim, ds[dim] if dim in ds.coords else None)
        if role and role not in out:
            out[role] = dim
            taken.add(dim)
    if "lon" in out and "lat" in out:
        out["grid"] = "regular"
        return out
    if "x" in out and "y" in out and out["x"] in ds.coords and out["y"] in ds.coords:
        out["grid"] = "projected"
        return out
    # curvilinear: 2-D longitude / latitude coordinates
    lon2d = lat2d = None
    for name, c in ds.variables.items():
        if c.ndim != 2:
            continue
        r = _role(name, c)
        if r == "lon" and lon2d is None:
            lon2d = name
        elif r == "lat" and lat2d is None:
            lat2d = name
    if lon2d and lat2d and ds[lon2d].dims == ds[lat2d].dims:
        out.update(grid="curvilinear", lon2d=lon2d, lat2d=lat2d, y=ds[lon2d].dims[0], x=ds[lon2d].dims[1])
        return out
    out["grid"] = "unknown"
    return out


def describe(ds: xr.Dataset, **given) -> dict:
    """Summary of a Dataset: dimensions, detected axes, coordinate ranges and variables."""
    try:
        axes = detect_axes(ds, **given)
    except KeyError as err:
        axes = {"error": str(err)}

    def span(name):
        c = ds[name]
        if c.size == 0:
            return None
        v = c.values
        if np.issubdtype(v.dtype, np.datetime64):
            return [str(pd.Timestamp(v.min())), str(pd.Timestamp(v.max()))]
        if np.issubdtype(v.dtype, np.number):
            return [float(np.nanmin(v)), float(np.nanmax(v))]
        return [str(v.flat[0]), str(v.flat[-1])]

    variables = {}
    for name, v in ds.data_vars.items():
        variables[str(name)] = dict(
            dims=[str(d) for d in v.dims], shape=[int(s) for s in v.shape], dtype=str(v.dtype),
            units=str(v.attrs.get("units", "")), long_name=str(v.attrs.get("long_name", v.attrs.get("standard_name", ""))),
            size_mb=round(v.size * 4 / 1e6, 1))
    return dict(
        title=str(ds.attrs.get("title", "")),
        dims={str(k): int(n) for k, n in ds.sizes.items()},
        axes={k: str(v) for k, v in axes.items()},
        coords={str(k): span(k) for k in ds.coords if ds[k].ndim == 1},
        variables=variables,
    )


# ------------------------------------------------------------------------------------- resampling
def _regular(values: np.ndarray) -> bool:
    if values.size < 3:
        return True
    d = np.diff(values)
    return bool(np.all(np.abs(d - d.mean()) <= 1e-3 * abs(d.mean())))


def regrid_nearest(ds: xr.Dataset, lon2d: np.ndarray, lat2d: np.ndarray, ydim: str, xdim: str,
                   res: float | None = None, max_cells: int = 1500) -> xr.Dataset:
    """Resample the variables on (ydim, xdim) to a regular lon/lat grid, nearest neighbour."""
    from scipy.spatial import cKDTree

    lon2d = (np.asarray(lon2d, float) + 180) % 360 - 180
    lat2d = np.asarray(lat2d, float)
    ok = np.isfinite(lon2d) & np.isfinite(lat2d)

    def xyz(lon, lat):
        lo, la = np.radians(lon), np.radians(lat)
        return np.c_[np.cos(la) * np.cos(lo), np.cos(la) * np.sin(lo), np.sin(la)]

    if res is None:                                      # median spacing of the source grid, in degrees
        dy = np.nanmedian(np.abs(np.diff(lat2d, axis=0))) if lat2d.shape[0] > 1 else np.nan
        dx = np.nanmedian(np.abs(np.diff(lon2d, axis=1)) * np.cos(np.radians(lat2d[:, 1:]))) if lon2d.shape[1] > 1 else np.nan
        res = float(np.nanmax([np.nanmin([dy, dx]), 1e-4]))
    w, e, s, n = lon2d[ok].min(), lon2d[ok].max(), lat2d[ok].min(), lat2d[ok].max()
    res = max(res, (e - w) / max_cells, (n - s) / max_cells)
    lon = np.arange(w + res / 2, e, res)
    lat = np.arange(s + res / 2, n, res)
    tree = cKDTree(xyz(lon2d[ok], lat2d[ok]))
    glon, glat = np.meshgrid(lon, lat)
    dist, k = tree.query(xyz(glon.ravel(), glat.ravel()))
    src = np.flatnonzero(ok.ravel())[k]
    iy, ix = np.unravel_index(src, lon2d.shape)
    far = (dist > np.radians(res) * 1.5).reshape(glon.shape)
    sel = {ydim: xr.DataArray(iy.reshape(glon.shape), dims=("lat", "lon")),
           xdim: xr.DataArray(ix.reshape(glon.shape), dims=("lat", "lon"))}
    keep = [v for v in ds.data_vars if {ydim, xdim} <= set(ds[v].dims)]
    drop = [c for c in ds.coords if {ydim, xdim} & set(ds[c].dims)]
    out = ds[keep].drop_vars(drop, errors="ignore").isel(sel)
    out = out.where(~xr.DataArray(far, dims=("lat", "lon")))
    out = out.assign_coords(lon=("lon", lon, {"units": "degrees_east"}), lat=("lat", lat, {"units": "degrees_north"}))
    out.attrs = ds.attrs
    return out


def _projected_lonlat(ds: xr.Dataset, xdim: str, ydim: str, crs: str | None):
    from pyproj import CRS, Transformer

    if crs is None:
        for v in list(ds.data_vars.values()) + [ds[c] for c in ds.coords]:
            gm = v.attrs.get("grid_mapping")
            if gm and gm in ds.variables:
                a = ds[gm].attrs
                crs = a.get("crs_wkt") or a.get("spatial_ref") or a.get("proj4") or CRS.from_cf(a)
                break
        for name in ("spatial_ref", "crs"):
            if crs is None and name in ds.variables:
                a = ds[name].attrs
                crs = a.get("crs_wkt") or a.get("spatial_ref")
        if crs is None and ds.attrs.get("crs"):
            crs = ds.attrs["crs"]
    if crs is None:
        raise ValueError("projected grid without a known CRS: give it (crs='EPSG:32631', --crs EPSG:32631)")
    tr = Transformer.from_crs(CRS.from_user_input(crs), CRS.from_epsg(4326), always_xy=True)
    gx, gy = np.meshgrid(ds[xdim].values.astype(float), ds[ydim].values.astype(float))
    return tr.transform(gx, gy)


# ---------------------------------------------------------------------------------- standardise
def standardise(ds: xr.Dataset, *, variables: list[str] | None = None, lon: str | None = None,
                lat: str | None = None, time: str | None = None, z: str | None = None,
                crs: str | None = None, notes: list[str] | None = None) -> xr.Dataset:
    """Return a Dataset with dims exactly (time, z, lat, lon), see the module docstring."""
    notes = notes if notes is not None else []
    if variables:
        missing = [v for v in variables if v not in ds.data_vars]
        if missing:
            raise KeyError(f"unknown variables {missing}; available: {', '.join(map(str, ds.data_vars))}")
        ds = ds[variables]
    axes = detect_axes(ds, lon=lon, lat=lat, time=time, z=z)

    if axes["grid"] in ("projected", "curvilinear"):
        if axes["grid"] == "projected":
            lon2d, lat2d = _projected_lonlat(ds, axes["x"], axes["y"], crs)
            ydim, xdim = axes["y"], axes["x"]
        else:
            lon2d, lat2d = ds[axes["lon2d"]].values, ds[axes["lat2d"]].values
            ydim, xdim = axes["y"], axes["x"]
        notes.append(f"{axes['grid']} grid ({ydim}, {xdim}) resampled to a regular longitude-latitude grid (nearest neighbour)")
        ds = regrid_nearest(ds, lon2d, lat2d, ydim, xdim)
        axes = detect_axes(ds, time=axes.get("time"), z=axes.get("z"))
    if axes["grid"] != "regular":
        raise ValueError(f"no longitude/latitude axes found among the dims {list(map(str, ds.dims))}: "
                         "name them (lon=..., lat=... / --lon --lat)")

    ren = {axes[r]: r for r in ROLES if r in axes and axes[r] != r}
    # a variable that already bears a role name (cfgrib's scalar "time" beside "valid_time") is dropped
    clash = [r for r in set(ren.values()) if r in ds.variables and r not in ren]
    ds = ds.drop_vars(clash).rename(ren)

    # keep the numeric variables that lie on the grid
    keep = []
    for v in ds.data_vars:
        da = ds[v]
        if not {"lat", "lon"} <= set(da.dims) or not np.issubdtype(da.dtype, np.number) or da.dtype == bool:
            continue
        keep.append(v)
    if not keep:
        raise ValueError("no numeric variable on the longitude/latitude grid")
    has_z = "z" in ds.dims and any("z" in ds[v].dims for v in keep)
    has_t = "time" in ds.dims and any("time" in ds[v].dims for v in keep)
    for axis, present in (("z", has_z), ("time", has_t)):
        if present:
            lacking = [v for v in keep if axis not in ds[v].dims]
            if lacking:
                notes.append(f"left out (no {axis} axis, build them as another cube): {', '.join(map(str, lacking))}")
                keep = [v for v in keep if v not in lacking]
    ds = ds[keep]

    # other dimensions: first index
    for d in [d for d in ds.dims if d not in ROLES]:
        notes.append(f"dimension {d!r} ({ds.sizes[d]}) reduced to its first index")
        ds = ds.isel({d: 0}, drop=True)
    ds = ds.drop_vars([c for c in ds.coords if c not in ROLES])

    # horizontal axes
    lonv = ds["lon"].values.astype(float)
    if np.nanmax(lonv) > 180:
        ds = ds.assign_coords(lon=(lonv + 180) % 360 - 180)
    ds = ds.sortby("lon").sortby("lat")
    for ax in ("lon", "lat"):
        v = ds[ax].values.astype(float)
        if not _regular(v):
            new = np.linspace(v[0], v[-1], v.size)
            ds = ds.sel({ax: new}, method="nearest").assign_coords({ax: new})
            notes.append(f"irregular {ax} resampled to {v.size} regular steps (nearest)")
    ds["lon"].attrs.update(units="degrees_east", long_name="Longitude")
    ds["lat"].attrs.update(units="degrees_north", long_name="Latitude")

    # vertical axis
    if has_z:
        zc = ds["z"]
        attrs = {k: v for k, v in zc.attrs.items()}
        name = _lower(axes.get("z", "z"))
        std, units = _lower(attrs.get("standard_name", "")), _lower(attrs.get("units", ""))
        zv = zc.values
        if np.issubdtype(zv.dtype, np.number):
            zv = zv.astype(float)
            depthlike = "depth" in name or std == "depth"
            if depthlike and np.nanmax(zv) <= 0:
                ds = ds.assign_coords(z=-zv)
                notes.append("negative depths made positive")
            up = _lower(attrs.get("positive", "")) == "up" and not depthlike or \
                any(k in name or k in std for k in ("height", "altitude", "elevation"))
            pressure = units in PRESSURE_UNITS or std == "air_pressure" or name.startswith(("pres", "plev", "isobaric"))
            ds = ds.sortby("z", ascending=not up or pressure)
        ds["z"].attrs = attrs
        if "long_name" not in attrs:                     # "deptht", "lev", "plev"... -> a readable name
            down = _lower(attrs.get("positive", "")) == "down"
            ds["z"].attrs["long_name"] = (
                "Pressure" if units in PRESSURE_UNITS or std == "air_pressure" else
                "Depth" if "depth" in name or "depth" in std or down else
                "Height" if any(k in name or k in std for k in ("height", "altitude", "elevation")) else
                str(axes.get("z", "level")).capitalize())
    else:
        ds = ds.expand_dims(z=[0.0])
        ds["z"].attrs.update(datacube_missing=1, long_name="Level")
    if not has_t:
        ds = ds.expand_dims(time=[0])
        ds["time"].attrs.update(datacube_missing=1)
    else:
        ds = ds.sortby("time")

    out = ds.transpose(*ROLES)
    for v in out.data_vars:
        out[v].attrs.setdefault("long_name", str(v))
    return out


# --------------------------------------------------------------------------- subset and size budget
def subset(ds: xr.Dataset, *, bbox=None, time=None, z=None, notes: list[str] | None = None) -> xr.Dataset:
    """bbox = (west, south, east, north); time = (start, end) (dates or indices); z = (min, max)."""
    notes = notes if notes is not None else []
    if bbox:
        w, s, e, n = map(float, bbox)
        if w > e:
            raise ValueError("bbox crossing the antimeridian is not supported: build two cubes")
        ds = ds.sel(lon=slice(w, e), lat=slice(s, n))
        if not ds.sizes["lon"] or not ds.sizes["lat"]:
            raise ValueError(f"the bbox {bbox} does not overlap the data")
    if time and not ds["time"].attrs.get("datacube_missing"):
        a, b = (None if x in (None, "") else x for x in time)
        if np.issubdtype(ds["time"].dtype, np.datetime64):
            ds = ds.sel(time=slice(a, b))
        else:
            ds = ds.isel(time=slice(None if a is None else int(a), None if b is None else int(b) + 1))
        if not ds.sizes["time"]:
            raise ValueError(f"no time step between {a} and {b}")
    if z and not ds["z"].attrs.get("datacube_missing"):
        lo, hi = (float(x) for x in z)
        zv = ds["z"].values
        ds = ds.isel(z=np.flatnonzero((zv >= min(lo, hi)) & (zv <= max(lo, hi))))
        if not ds.sizes["z"]:
            raise ValueError(f"no level between {lo} and {hi}")
    return ds


def evenly(n: int, k: int) -> np.ndarray:
    return np.unique(np.round(np.linspace(0, n - 1, k)).astype(int))


def fit_budget(ds: xr.Dataset, *, max_cells: int = 500, max_levels: int = 100, max_times: int = 366,
               max_voxels: int = 40_000_000, coarsen: str = "stride", notes: list[str] | None = None) -> xr.Dataset:
    """Make the cube small enough for a browser.

    At most ``max_cells`` grid cells along lon and lat, ``max_levels`` levels, ``max_times`` time
    steps (evenly spaced ones are kept) and ``max_voxels`` values per variable (time x z x lat x lon;
    40 M = 80 MB per variable in the browser). Beyond that the grid is coarsened first (down to 150
    cells a side), then the levels (down to 20), then the time steps. ``coarsen`` = "stride" keeps
    one cell out of f, "mean" averages blocks of f x f cells (reads all the data)."""
    notes = notes if notes is not None else []
    size = lambda: int(np.prod([ds.sizes[d] for d in ("time", "z", "lat", "lon")]))   # noqa: E731

    def coarsen_by(f):
        nonlocal ds
        before = (ds.sizes["lat"], ds.sizes["lon"])
        if coarsen == "mean":
            ds = ds.coarsen(lat=f, lon=f, boundary="trim").mean()
        else:
            ds = ds.isel(lat=slice(f // 2, None, f), lon=slice(f // 2, None, f))
        notes.append(f"grid {before[0]} x {before[1]} -> {ds.sizes['lat']} x {ds.sizes['lon']} "
                     f"({'block mean' if coarsen == 'mean' else 'one cell'} of {f} x {f})")

    def keep(dim, k):
        nonlocal ds
        if ds.sizes[dim] > k:
            notes.append(f"{dim}: {k} evenly spaced steps kept out of {ds.sizes[dim]}")
            ds = ds.isel({dim: evenly(ds.sizes[dim], k)})

    f = int(np.ceil(max(ds.sizes["lat"], ds.sizes["lon"]) / max_cells))
    if f > 1:
        coarsen_by(f)
    keep("z", max_levels)
    keep("time", max_times)
    if size() > max_voxels:                               # then the voxel budget
        side = max(ds.sizes["lat"], ds.sizes["lon"])
        f = int(np.ceil(min(np.sqrt(size() / max_voxels), side / 150)))
        if f > 1:
            coarsen_by(f)
    if size() > max_voxels:
        keep("z", max(20, int(ds.sizes["z"] * max_voxels / size())))
    if size() > max_voxels:
        keep("time", max(1, int(ds.sizes["time"] * max_voxels / size())))
    if size() > max_voxels:
        coarsen_by(int(np.ceil(np.sqrt(size() / max_voxels))))
    return ds
