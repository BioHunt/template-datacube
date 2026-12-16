"""
export_cube.py - add every depth level of the 4DMED cube to the dashboard data of one storm,
for the movable "depth slice" of the 3D view.

export_data.py only exports the maps at the few depths of MAP_DEPTHS_M, because that is all the
notebook stores. This script goes back to the remote datacube (URL and variable names are read from
the run_config.json written by the notebook) and extracts the same region and dates at all depths.

Run export_data.py first: the grid, the dates and the quantisation limits are read from its meta.json.

Output, in dashboard/data/<storm>/:
    cube_<var>_t<i>.bin.gz     one file per variable and date: [depth, lat, lon] uint16, delta-coded
                               along lon, quantised like the maps
    meta.json                  gains "cube": {"depths": [...]}

Usage
    python dashboard/export_cube.py outputs/ianos
    python dashboard/export_cube.py outputs/ianos --step 2      # one level out of two (half the size)

Needs xarray, zarr, dask, fsspec and aiohttp (see environment.yml). Downloads a few GB.
"""
from __future__ import annotations

import argparse
import gzip
import itertools
import json
import time
from pathlib import Path

import numpy as np
import xarray as xr

from export_data import quantise


def nearest_index(axis: np.ndarray, values: np.ndarray, what: str) -> np.ndarray:
    idx = np.abs(axis[:, None] - values[None, :]).argmin(0)
    if np.abs(axis[idx] - values).max() > 1e-3 or np.any(np.diff(idx) != 1):
        raise ValueError(f"the dashboard {what} grid is not a contiguous part of the cube grid")
    return idx


def export(output_dir: Path, out_root: Path, step: int) -> None:
    cfg = json.loads((output_dir / "run_config.json").read_text())
    out = out_root / output_dir.name.lower()
    meta_file = out / "meta.json"
    meta = json.loads(meta_file.read_text())
    m = meta["map"]

    ds = xr.open_zarr(cfg["BIO_CUBE_URL"], group=str(cfg["CUBE_LEVEL"]), consolidated=None)
    lat = m["lat0"] + m["dlat"] * np.arange(m["nlat"])
    lon = m["lon0"] + m["dlon"] * np.arange(m["nlon"])
    ilat = nearest_index(ds.lat.values.astype(float), lat, "latitude")
    ilon = nearest_index(ds.lon.values.astype(float), lon, "longitude")
    days = np.array(meta["dates"], dtype="datetime64[ns]")
    itime = np.flatnonzero(np.isin(ds.time.values.astype("datetime64[D]"), days.astype("datetime64[D]")))
    if itime.size != days.size:
        raise ValueError("some dashboard dates are missing from the cube")
    depth = np.abs(ds.depth.values.astype(float))                    # stored negative in the cube
    idepth = np.flatnonzero(depth <= cfg["MAX_DEPTH_M"] + 1e-6)[::step]
    sub = ds.isel(time=itime, lat=slice(ilat[0], ilat[-1] + 1), lon=slice(ilon[0], ilon[-1] + 1))

    source = {name: src for src, name in cfg["BIO_VARIABLES"].items()}   # harmonised name -> cube name

    def read(name: str) -> np.ndarray:
        """One variable over the region, [time, depth, lat, lon]; read chunk by chunk, each one retried."""
        da = sub[source[name]]
        out_a = np.empty([da.sizes[d] for d in da.dims], "float32")
        edges = [np.concatenate([[0], np.cumsum(c)]) for c in da.chunks]
        pieces = list(itertools.product(*[range(len(e) - 1) for e in edges]))
        for n, piece in enumerate(pieces, 1):
            sl = tuple(slice(int(e[i]), int(e[i + 1])) for e, i in zip(edges, piece))
            for attempt in range(8):
                try:
                    out_a[sl] = da.data[sl].compute()
                    break
                except Exception as err:                         # dropped connections are common on large shards
                    if attempt == 7:
                        raise
                    print(f"    retry {attempt + 1} ({type(err).__name__})", flush=True)
                    time.sleep(3 * (attempt + 1))
            print(f"  {source[name]}: chunk {n}/{len(pieces)}", flush=True)
        order = [da.dims.index(d) for d in ("time", "depth", "lat", "lon")]
        return out_a.transpose(order)[:, idepth]

    total = 0
    for key, v in meta["variables"].items():
        print(f"{key}", flush=True)
        if all((out / f"cube_{key}_t{t}.bin.gz").exists() for t in range(days.size)):
            print("  already exported, skipped (delete its cube_* files to redo it)")
            continue
        if key == "speed_geo":
            a = np.hypot(read("u_geo"), read("v_geo"))
        elif key in source:
            a = read(key)
        else:
            print("  not in the cube, skipped")
            continue
        q = quantise(a, v["min"], v["max"], v["log"])                    # values beyond the map range are clipped
        del a
        d = q.copy()
        d[..., 1:] = q[..., 1:] - q[..., :-1]
        for t in range(d.shape[0]):
            p = out / f"cube_{key}_t{t}.bin.gz"
            p.write_bytes(gzip.compress(np.ascontiguousarray(d[t]).tobytes(), 6))
            total += p.stat().st_size

    meta["cube"] = dict(depths=[float(x) for x in depth[idepth]])
    meta_file.write_text(json.dumps(meta, separators=(",", ":")))
    print(f"{len(idepth)} depths x {days.size} dates -> {out}  ({total / 1e6:.0f} MB)")


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("output_dir", type=Path, help="notebook output folder of one storm, e.g. outputs/ianos")
    ap.add_argument("--out", type=Path, default=Path(__file__).parent / "data", help="dashboard data folder")
    ap.add_argument("--step", type=int, default=1, help="keep one depth level out of STEP (default: all)")
    args = ap.parse_args()
    export(args.output_dir, args.out, args.step)
