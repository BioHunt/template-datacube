"""Write a standardised cube (dims time, z, lat, lon) as the files read by the web viewer.

Output, in ``<out>/<cube id>/``:

    meta.json            grid, time steps, levels, variables (colour limits, colormap), paths
    <var>_t<i>.bin.gz    one file per variable and time step: [z, lat, lon] uint16, values quantised
                         on 4095 levels between the variable's min and max (log10 for log variables),
                         65535 = no data, delta-coded along lon, gzip

and ``<out>/index.json``, the list of the cubes (the first one is shown by default).
This is a display product, not an archive: save the cube itself with :func:`save_cube`.
"""
from __future__ import annotations

import gzip
import json
import re
import shutil
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd
import xarray as xr

FORMAT = 1
LEVELS = 4095
NODATA = 65535
ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")

# (pattern on "name long_name standard_name", cmocean colormap, matplotlib fallback, log scale)
CMAP_RULES = [
    (r"chl|chlorophyll|phyto", "algae", "Greens", True),
    (r"ndvi|evi\b|vegetation|leaf", "algae", "YlGn", False),
    (r"\btemp|temperature|\bsst\b|thetao|\bt2m\b|\btas\b|\btos\b|\bskt\b", "thermal", "inferno", False),
    (r"salin|\bsss\b|\bso\b|\bsos\b|\bsal\b|\bpsal\b", "haline", "viridis", False),
    (r"dens|\brho\b|sigma", "dense", "Blues", False),
    (r"oxy|\bo2\b|\bdoxy\b", "oxy", "YlOrRd", False),
    (r"(^|[\s_])(u|v|w|uo|vo|wo|u10|v10|ugos|vgos)([\s_]|$)|anom|\bsla\b|delta|diff|bias|tendency|vortic|diverg",
     "balance", "RdBu_r", False),
    (r"speed|\bspd\b|\bws\b|magnitude|\bwind\b|current", "speed", "YlGnBu", False),
    (r"precip|rain|\btp\b|\bpr\b|snow", "rain", "Blues", False),
    (r"bathy|elevation|topo|\bdepth\b|\bdeptho\b", "deep", "viridis", False),
    (r"\bice\b|\bsic\b|siconc", "ice", "Blues_r", False),
    (r"cloud|\btcc\b|aerosol|\baod\b", "gray", "gray", False),
    (r"^count\b|number of points", "matter", "magma", False),
]
FALLBACK = {"algae": "Greens", "thermal": "inferno", "haline": "viridis", "dense": "Blues", "speed": "YlGnBu",
            "balance": "RdBu_r", "rain": "Blues", "deep": "viridis", "ice": "Blues_r", "gray": "gray",
            "matter": "magma", "oxy": "YlOrRd"}


def colormap_hex(name: str) -> str:
    """256 RGB triplets as one hex string; cmocean names when cmocean is installed, else matplotlib."""
    cmap = None
    try:
        import cmocean.cm as cmo
        cmap = getattr(cmo, name, None)
    except ImportError:
        pass
    if cmap is None:
        import matplotlib
        try:
            cmap = matplotlib.colormaps[name]
        except KeyError:
            cmap = matplotlib.colormaps[FALLBACK.get(name, "viridis")]
    rgb = (np.asarray(cmap(np.linspace(0, 1, 256)))[:, :3] * 255).round().astype("uint8")
    return rgb.tobytes().hex()


def guess_style(name: str, attrs: dict) -> tuple[str, bool]:
    text = " ".join([name, str(attrs.get("long_name", "")), str(attrs.get("standard_name", ""))]).lower()
    for pattern, cmap, _fallback, log in CMAP_RULES:
        if re.search(pattern, text):
            return cmap, log
    return "viridis", False


def quantise(a: np.ndarray, lo: float, hi: float, log: bool) -> np.ndarray:
    with np.errstate(invalid="ignore", divide="ignore"):
        v = np.log10(a) if log else a
        q = np.round((v - lo) / (hi - lo) * LEVELS)
    return np.where(np.isfinite(q), np.clip(q, 0, LEVELS), NODATA).astype("<u2")


def _sample(a: np.ndarray, n: int = 2_000_000) -> np.ndarray:
    a = a[np.isfinite(a)]
    return a[:: max(1, a.size // n)]


def _pct(a: np.ndarray, q) -> list[float]:
    return [float(x) for x in np.percentile(a, q)] if a.size else [0.0, 1.0]


def _units(units, name: str, attrs) -> str:
    """CF units as a reader expects them: "0.001" is a salinity or a per-mille ratio, "1" means no unit."""
    u = str(units or "").strip()
    if u in ("0.001", "1e-3", "1e-03", "1.e-3", "psu", "PSU", "pss-78", "PSS-78"):
        about = f"{name} {attrs.get('standard_name', '')} {attrs.get('long_name', '')}".lower()
        return "PSU" if "salin" in about else "\u2030"
    if u in ("degrees_C", "degree_C", "degree_Celsius", "degrees_Celsius", "degC", "deg_C", "celsius", "Celsius"):
        return "\u00b0C"
    return "" if u in ("1", "-", "none", "None") else u


def safe_key(name: str, taken: set) -> str:
    key = re.sub(r"[^A-Za-z0-9_-]+", "_", str(name)).strip("_") or "var"
    base, n = key, 2
    while key in taken:
        key, n = f"{base}_{n}", n + 1
    taken.add(key)
    return key


def _cap(text: str) -> str:
    return text[:1].upper() + text[1:]


def _number(x: float) -> float:
    return float(f"{x:.6g}")


def _time_labels(t: xr.DataArray) -> list[str]:
    v = t.values
    if np.issubdtype(v.dtype, np.datetime64):
        idx = pd.DatetimeIndex(v)
        fmt = "%Y-%m-%d" if (idx == idx.normalize()).all() else "%Y-%m-%dT%H:%M"
        return [d.strftime(fmt) for d in idx]
    if v.dtype == object and v.size and hasattr(v.flat[0], "strftime"):     # cftime dates
        return [d.strftime("%Y-%m-%d") for d in v]
    units = str(t.attrs.get("units", ""))
    return [f"{x:g}{' ' + units if units else ''}" if isinstance(x, (int, float, np.number)) else str(x) for x in v]


def export_cube(ds: xr.Dataset, out: Path, cube_id: str, *, title: str | None = None,
                description: str | None = None, source: str | None = None, log: list[str] | None = None,
                cmaps: dict[str, str] | None = None, paths: list[dict] | None = None,
                notes: list[str] | None = None, make_default: bool = False) -> dict:
    """Export the standardised cube ``ds`` to ``out/cube_id/`` and register it in ``out/index.json``."""
    if not ID.match(cube_id):
        raise ValueError(f"cube id {cube_id!r}: letters, digits, - and _ only (max 64)")
    if tuple(ds.dims) and set(ds.dims) != {"time", "z", "lat", "lon"}:
        raise ValueError(f"run standardise() first: dims are {tuple(ds.dims)}")
    out = Path(out)
    folder = out / cube_id
    if folder.exists():
        shutil.rmtree(folder)                       # a re-export replaces the cube
    folder.mkdir(parents=True)
    lon, lat = ds["lon"].values.astype(float), ds["lat"].values.astype(float)
    nt, nz, ny, nx = (ds.sizes[d] for d in ("time", "z", "lat", "lon"))

    variables, taken, total = {}, set(), 0
    for name in ds.data_vars:
        da = ds[name].transpose("time", "z", "lat", "lon")
        a = np.asarray(da.values, dtype="float32")        # bounded by fit_budget()
        ok = np.isfinite(a)
        if not ok.any():
            (notes if notes is not None else []).append(f"{name}: no data in the cube, left out")
            continue
        # the quantisation range comes from the whole array (a sample would clip the extremes);
        # the sample only serves the percentiles of the colour range
        amin = float(np.min(a, where=ok, initial=np.inf))
        amax = float(np.max(a, where=ok, initial=-np.inf))
        finite = _sample(a)
        cmap, logged = guess_style(str(name), da.attrs)
        if cmaps and name in cmaps:
            cmap = cmaps[name]
        if log is not None:
            logged = name in log
        elif not logged and amin > 0:
            p = np.percentile(finite, [1, 99])
            logged = bool(p[0] > 0 and p[1] / p[0] > 1000)
        if logged:
            pos = a > 0
            if pos.any():
                lo = float(np.log10(np.min(a, where=pos, initial=np.inf)))
                hi = float(np.log10(amax))
                finite = finite[finite > 0]
                if not finite.size:
                    finite = _sample(a[pos])
                if amin <= 0:
                    (notes if notes is not None else []).append(
                        f"{name}: logarithmic colour scale, values <= 0 shown as no data")
            else:
                logged = False
        if not logged:
            lo, hi = amin, amax
        vals = np.log10(finite) if logged else finite
        if hi <= lo:
            hi = lo + (abs(lo) * 1e-3 or 1.0)
        if cmap == "balance" and amin < 0 < amax and not logged:
            m = _pct(np.abs(finite), [98])[0] or max(-amin, amax)
            clim = [-m, m]
        else:
            clim = _pct(vals, [2, 99.5] if logged else [2, 98])
            if clim[1] <= clim[0]:
                clim = [lo, hi]
            if logged:
                clim = [10 ** c for c in clim]
        del ok
        if nt > 1:
            d = _sample(np.abs(a - a[:1]))
            aclim = _pct(d, [98])[0] if d.size else 0.0
        else:
            aclim = 0.0
        if not aclim > 0:
            aclim = (clim[1] - clim[0]) / 4 or 1.0

        q = quantise(a, lo, hi, logged)
        del a
        q[..., 1:] = q[..., 1:] - q[..., :-1].copy()      # delta along lon (uint16 wraps around)
        key = safe_key(str(name), taken)
        for t in range(nt):
            p = folder / f"{key}_t{t}.bin.gz"
            p.write_bytes(gzip.compress(np.ascontiguousarray(q[t]).tobytes(), 6))
            total += p.stat().st_size
        attrs = da.attrs
        long_name = str(attrs.get("long_name") or "")
        label = long_name if 0 < len(long_name) <= 40 else str(name).replace("_", " ")
        variables[key] = dict(
            name=str(name), label=_cap(label), long_name=long_name[:300], units=_units(attrs.get("units"), str(name), attrs),
            cmap=cmap, log=logged, min=lo, max=hi, clim=[_number(c) for c in clim], aclim=_number(aclim))
    if not variables:
        shutil.rmtree(folder)
        raise ValueError("no variable with data in the cube")

    zc, tc = ds["z"], ds["time"]
    zmeta = None if zc.attrs.get("datacube_missing") else dict(
        label=_cap(str(zc.attrs.get("long_name", "Level"))), units=str(zc.attrs.get("units", "")),
        values=[_number(float(v)) if np.issubdtype(np.asarray(v).dtype, np.number) else str(v) for v in zc.values])
    meta = dict(
        format=FORMAT, id=cube_id,
        title=title or str(ds.attrs.get("title", "")) or cube_id,
        description=description or str(ds.attrs.get("summary", ds.attrs.get("description", ""))),
        source=source or str(ds.attrs.get("source", "")),
        created=datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        notes=list(notes or []),
        levels=LEVELS,
        grid=dict(lon0=_number(lon[0]), dlon=_number((lon[-1] - lon[0]) / (nx - 1)) if nx > 1 else 0.1, nlon=nx,
                  lat0=_number(lat[0]), dlat=_number((lat[-1] - lat[0]) / (ny - 1)) if ny > 1 else 0.1, nlat=ny),
        time=dict(label=_cap(str(tc.attrs.get("long_name", "Time"))) if not tc.attrs.get("datacube_missing") else "Time",
                  values=_time_labels(tc) if not tc.attrs.get("datacube_missing") else ["single"],
                  missing=bool(tc.attrs.get("datacube_missing"))),
        z=zmeta,
        variables=variables,
        colormaps={n: colormap_hex(n) for n in sorted({v["cmap"] for v in variables.values()} | {"balance"})},
        paths=list(paths or []),
    )
    (folder / "meta.json").write_text(json.dumps(meta, separators=(",", ":"), ensure_ascii=False))
    register(out, cube_id, meta["title"], make_default)
    return dict(id=cube_id, folder=str(folder), title=meta["title"], shape=dict(time=nt, z=nz, lat=ny, lon=nx),
                variables=list(variables), size_mb=round(total / 1e6, 2), notes=meta["notes"])


def register(out: Path, cube_id: str, title: str, make_default: bool = False) -> None:
    index_file = Path(out) / "index.json"
    index = json.loads(index_file.read_text()) if index_file.exists() else []
    index = [e for e in index if e.get("id") != cube_id]
    entry = dict(id=cube_id, title=title)
    index.insert(0, entry) if make_default else index.append(entry)
    index_file.write_text(json.dumps(index, indent=1, ensure_ascii=False))


def list_cubes(out: Path) -> list[dict]:
    out = Path(out)
    index_file = out / "index.json"
    result = []
    for e in json.loads(index_file.read_text()) if index_file.exists() else []:
        folder = out / e["id"]
        try:
            meta = json.loads((folder / "meta.json").read_text())
        except (OSError, ValueError):
            result.append(dict(e, error="meta.json missing"))
            continue
        result.append(dict(id=e["id"], title=meta.get("title", ""), variables=list(meta["variables"]),
                           times=len(meta["time"]["values"]), levels=len(meta["z"]["values"]) if meta.get("z") else 1,
                           grid=[meta["grid"]["nlat"], meta["grid"]["nlon"]],
                           size_mb=round(sum(p.stat().st_size for p in folder.iterdir()) / 1e6, 2)))
    return result


def remove_cube(out: Path, cube_id: str) -> bool:
    if not ID.match(cube_id):
        raise ValueError(f"bad cube id {cube_id!r}")
    out = Path(out)
    folder = out / cube_id
    found = folder.exists()
    if found:
        shutil.rmtree(folder)
    index_file = out / "index.json"
    if index_file.exists():
        index = [e for e in json.loads(index_file.read_text()) if e.get("id") != cube_id]
        index_file.write_text(json.dumps(index, indent=1, ensure_ascii=False))
    return found


def save_cube(ds: xr.Dataset, path: Path) -> Path:
    """Save the cube itself (full precision): NetCDF for .nc, Zarr for .zarr. The axes added by
    standardise() for a missing time or vertical axis are dropped."""
    path = Path(path)
    for axis in ("time", "z"):
        if ds[axis].attrs.get("datacube_missing"):
            ds = ds.isel({axis: 0}, drop=True)
    if "z" in ds.coords:
        ds["z"].attrs.pop("datacube_missing", None)
    ds = ds.copy()
    ds.attrs.setdefault("Conventions", "CF-1.8")
    ds.attrs["history"] = (str(ds.attrs.get("history", "")) + f"\n{datetime.now(timezone.utc):%Y-%m-%dT%H:%M:%SZ} "
                           "standardised by the datacube package").strip()
    for k, v in list(ds.attrs.items()):                      # NetCDF-safe global attributes
        if not isinstance(v, (str, int, float, np.number, list, tuple, np.ndarray)):
            ds.attrs[k] = str(v)
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.suffix == ".zarr":
        ds.to_zarr(path, mode="w")
    else:
        enc = {v: {"zlib": True, "complevel": 4, "dtype": "float32"} for v in ds.data_vars}
        ds.to_netcdf(path, encoding=enc)
    return path
