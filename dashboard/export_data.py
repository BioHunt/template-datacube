"""
export_data.py - convert the notebook products of one storm into the compact
binary files read by the web dashboard (dashboard/index.html).

Input  (written by Section 1.4 of the notebook), e.g. outputs/ianos/:
    *_alongtrack_profiles.nc   profiles collocated with the track pixels
    *_level_maps.nc            maps around the track at a few depths
    *_track_clean.csv          storm track (time, lon, lat)

Output, e.g. dashboard/data/ianos/:
    meta.json                  grids, dates, track, pixels, colour limits, colormaps
    map_<var>.bin.gz           [time, depth, lat, lon]  uint16, delta-coded along lon
    along_<var>_b<k>.bin.gz    [time, depth, pixel]     uint16, delta-coded along depth
    diag_b<k>.bin.gz           [mld | dcm_depth][time, pixel] float32
    vec.bin.gz                 [time, depth, (u, v), lat, lon] float32, one cell out of 6
and dashboard/data/index.json, the list of exported storms.

Usage
    python dashboard/export_data.py outputs/ianos
    python dashboard/export_data.py outputs/<other_storm> --out dashboard/data

Values are quantised on 4095 levels between the variable's min and max (log10 for
chlorophyll); 65535 marks missing data. This is a display product, not an archive.
"""
from __future__ import annotations

import argparse
import gzip
import json
from pathlib import Path

import numpy as np
import pandas as pd
import xarray as xr

LEVELS = 4095
NODATA = 65535
VEC_STEP, VEC_START = 6, 3      # one current arrow every VEC_STEP grid cells

# key -> (label, units, colormap, log scale)
VARIABLES = {
    "chlorophyll": ("Chlorophyll-a", "mg m⁻³", "algae", True),
    "temperature": ("Temperature", "°C", "thermal", False),
    "salinity": ("Salinity", "PSU", "haline", False),
    "density": ("Density", "kg m⁻³", "dense", False),
    "speed_geo": ("Velocities", "m s⁻¹", "speed", False),
}
FALLBACK_CMAPS = {"algae": "Greens", "thermal": "inferno", "haline": "viridis", "dense": "Blues",
                  "speed": "YlGnBu", "balance": "RdBu_r"}


def colormap_hex(name: str) -> str:
    """256 RGB triplets as one hex string."""
    try:
        import cmocean.cm as cmo
        cmap = getattr(cmo, name)
    except ImportError:
        import matplotlib.pyplot as plt
        cmap = plt.get_cmap(FALLBACK_CMAPS[name])
    rgb = (np.asarray(cmap(np.linspace(0, 1, 256)))[:, :3] * 255).round().astype("uint8")
    return rgb.tobytes().hex()


def find(folder: Path, pattern: str) -> Path:
    hits = sorted(folder.glob(pattern))
    if not hits:
        raise FileNotFoundError(f"{pattern} not found in {folder} - run Section 1 of the notebook first")
    return hits[0]


def quantise(a: np.ndarray, lo: float, hi: float, log: bool) -> np.ndarray:
    with np.errstate(invalid="ignore", divide="ignore"):
        v = np.log10(a) if log else a
        q = np.round((v - lo) / (hi - lo) * LEVELS)
    return np.where(np.isfinite(q), np.clip(q, 0, LEVELS), NODATA).astype("<u2")


def write_delta(path: Path, q: np.ndarray, axis: int) -> int:
    """Delta-code along `axis` (wrapping uint16) and gzip. Returns the file size."""
    d = q.copy()
    sl_hi = [slice(None)] * q.ndim
    sl_lo = [slice(None)] * q.ndim
    sl_hi[axis], sl_lo[axis] = slice(1, None), slice(None, -1)
    d[tuple(sl_hi)] = q[tuple(sl_hi)] - q[tuple(sl_lo)]
    path.write_bytes(gzip.compress(np.ascontiguousarray(d).tobytes(), 9))
    return path.stat().st_size


def pct(a, q):
    a = a[np.isfinite(a)]
    return [float(x) for x in np.percentile(a, q)] if a.size else [0.0, 1.0]


def export(output_dir: Path, out_root: Path) -> Path:
    along = xr.open_dataset(find(output_dir, "*_alongtrack_profiles.nc")).load()
    maps = xr.open_dataset(find(output_dir, "*_level_maps.nc")).load()
    track = pd.read_csv(find(output_dir, "*_track_clean.csv"), parse_dates=["time"])
    for ds in (along, maps):
        if {"u_geo", "v_geo"} <= set(ds) and "speed_geo" not in ds:
            ds["speed_geo"] = np.hypot(ds.u_geo, ds.v_geo)

    storm = along.attrs.get("title", output_dir.name).split(":")[0].replace("Medicane ", "").strip()
    slug = output_dir.name.lower()
    out = out_root / slug
    out.mkdir(parents=True, exist_ok=True)

    days = pd.DatetimeIndex(along.time.values)
    if not days.equals(pd.DatetimeIndex(maps.time.values)):
        raise ValueError("along-track and level-map products do not share the same dates")
    boxes = [int(b) for b in along.box.values]
    total = 0
    variables = {}
    for key, (label, units, cmap, log) in VARIABLES.items():
        if key not in along or key not in maps:
            continue
        a = along[key].transpose("box", "time", "depth", "pixel").values
        m = maps[key].transpose("time", "depth", "lat", "lon").values
        both = np.concatenate([a.ravel(), m.ravel()])
        both = both[np.isfinite(both)]
        if log:
            both = np.log10(both[both > 0])
        lo, hi = float(both.min()), float(both.max())
        ref = a[0]                                     # 1-pixel box, as in the notebook figures
        clim = pct(np.log10(ref[ref > 0]) if log else ref, [2, 99.5] if log else [2, 98])
        if log:
            clim = [10 ** c for c in clim]
        aclim = pct(np.abs(ref - ref[:1]), [98])[0]    # change since the first date
        total += write_delta(out / f"map_{key}.bin.gz", quantise(m, lo, hi, log), axis=3)
        for i, b in enumerate(boxes):
            total += write_delta(out / f"along_{key}_b{b}.bin.gz", quantise(a[i], lo, hi, log), axis=1)
        variables[key] = dict(label=label, units=units, cmap=cmap, log=log, min=lo, max=hi,
                              clim=clim, aclim=aclim)

    for i, b in enumerate(boxes):
        diag = np.stack([
            (along[v].isel(box=i).transpose("time", "pixel").values if v in along
             else np.full((days.size, along.sizes["pixel"]), np.nan))
            for v in ("mld", "dcm_depth")]).astype("<f4")
        p = out / f"diag_b{b}.bin.gz"
        p.write_bytes(gzip.compress(diag.tobytes(), 9))
        total += p.stat().st_size

    # current direction: (u, v) on a coarse grid, for the arrows drawn over the velocity maps
    vectors = None
    if {"u_geo", "v_geo"} <= set(maps) and "speed_geo" in variables:
        uv = np.stack([maps[v].transpose("time", "depth", "lat", "lon").values[:, :, VEC_START::VEC_STEP, VEC_START::VEC_STEP]
                       for v in ("u_geo", "v_geo")], axis=2).astype("<f4")          # [time, depth, 2, lat, lon]
        p = out / "vec.bin.gz"
        p.write_bytes(gzip.compress(uv.tobytes(), 9))
        total += p.stat().st_size
        vectors = dict(step=VEC_STEP, start=VEC_START, nlat=uv.shape[3], nlon=uv.shape[4])

    passage_day = pd.DatetimeIndex(along.passage_day.values)
    lon, lat = maps.lon.values.astype(float), maps.lat.values.astype(float)
    meta = dict(
        storm=storm,
        title=along.attrs.get("title", ""),
        source=along.attrs.get("source_depth_resolved", ""),
        created=along.attrs.get("created", ""),
        levels=LEVELS,
        dates=[d.strftime("%Y-%m-%d") for d in days],
        map=dict(lon0=lon[0], dlon=float(np.diff(lon).mean()), nlon=lon.size,
                 lat0=lat[0], dlat=float(np.diff(lat).mean()), nlat=lat.size,
                 depths=[float(d) for d in maps.depth.values]),
        along=dict(
            npix=int(along.sizes["pixel"]),
            depths=[float(d) for d in along.depth.values],
            boxes=boxes,
            box_npix=[int(n) for n in along.box_npix.values],
            lon=np.round(along.lon.values, 4).tolist(),
            lat=np.round(along.lat.values, 4).tolist(),
            dist=np.round(along.distance_km.values, 2).tolist(),
            passage=[pd.Timestamp(t).strftime("%Y-%m-%dT%H:%M:%SZ") for t in along.passage_time.values],
            passage_day=[int(i) for i in days.get_indexer(passage_day)],
            ocean=along.is_ocean.values.astype(int).tolist() if "is_ocean" in along.coords or "is_ocean" in along
            else [1] * int(along.sizes["pixel"]),
        ),
        track=dict(t=[t.strftime("%Y-%m-%dT%H:%M:%SZ") for t in track.time],
                   lon=track.lon.round(4).tolist(), lat=track.lat.round(4).tolist()),
        variables=variables,
        vectors=vectors,
        colormaps={n: colormap_hex(n) for n in sorted({v["cmap"] for v in variables.values()} | {"balance"})},
    )
    if (out / "meta.json").exists():                   # keep what export_cube.py added
        old = json.loads((out / "meta.json").read_text())
        if "cube" in old:
            meta["cube"] = old["cube"]
    (out / "meta.json").write_text(json.dumps(meta, separators=(",", ":")))

    index_file = out_root / "index.json"
    index = json.loads(index_file.read_text()) if index_file.exists() else []
    if not any(e["id"] == slug for e in index):         # keep the order: the first storm is the one shown by default
        index.append(dict(id=slug, name=storm))
    index_file.write_text(json.dumps(index, indent=1))
    print(f"{storm}: {len(variables)} variables, {days.size} dates -> {out}  ({total / 1e6:.1f} MB)")
    return out


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("output_dir", type=Path, help="notebook output folder of one storm, e.g. outputs/ianos")
    ap.add_argument("--out", type=Path, default=Path(__file__).parent / "data", help="dashboard data folder")
    args = ap.parse_args()
    export(args.output_dir, args.out)
