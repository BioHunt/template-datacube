#!/usr/bin/env python
"""Validation of the ESA 4DMED-Sea reconstruction against in situ Argo profiles
around a Medicane (default: Ianos, September 2020).

Steps (each one is cached, delete the cache file to redo it):

1. fetch    Argo core (T/S) and BGC (chlorophyll) profiles from the Ifremer ERDDAP
            server, in a box around the storm track and a time window around the event
            -> data/insitu/<storm>_argo_core.csv.gz, <storm>_argo_bgc.csv.gz
2. matchup  quality control, interpolation of every profile on the 4DMED depth grid
            (3-150 m, 1 m), and extraction of the 4DMED profile at the nearest pixel
            on the same calendar day
            -> outputs/<storm>/validation/matchups.nc
3. stats    error statistics by depth and by subset, and the observed and reconstructed
            change between the last profile before and the profiles after the storm
            -> outputs/<storm>/validation/*.csv
4. figures  -> outputs/<storm>/validation/figures/*.png

Usage (from the repository root):
    python validation/validate_insitu.py                 # all steps
    python validation/validate_insitu.py --steps stats figures
"""
from __future__ import annotations

import argparse
import io
import urllib.parse
from pathlib import Path

import gsw
import numpy as np
import pandas as pd
import requests
import xarray as xr

# ------------------------------------------------------------------ configuration
STORM_NAME = "Ianos"
TRACK_CSV = Path("data/medicanes/high_res_track/ianos.csv")
BIO_CUBE_URL = "https://s3.waw4-1.cloudferro.com/EarthCODE/OSCAssets/4dmed/4dmed-bp.zarr/"
CUBE_LEVEL = "0"                                  # 1/24 degree
CUBE_VARIABLES = {"TEMP3D": "temperature", "SAL3D": "salinity",
                  "DS3D": "density", "CHL3D": "chlorophyll"}

ERDDAP = "https://erddap.ifremer.fr/erddap/tabledap"
BOX_MARGIN_DEG = 3.0          # search box = track bounding box + this margin
DAYS_BEFORE = 21              # profiles from (first track time - DAYS_BEFORE)
DAYS_AFTER = 21               # ... to (last track time + DAYS_AFTER)
MAX_PRES_DBAR = 170.0

GOOD_QC = {"1", "2"}                    # Argo flags kept for pressure, temperature, salinity
GOOD_QC_CHL = {"1", "2", "5", "8"}      # adjusted chlorophyll: also "changed" and "interpolated"
MAX_GAP_M = 15.0              # no interpolation across a vertical gap larger than this

MLD_REF_DEPTH_M = 10.0        # same mixed-layer criterion as the main notebook
MLD_DENSITY_THRESHOLD = 0.03

NEAR_TRACK_KM = 200.0         # "near the track" (same radius as the 200 km track buffer)
PRE_WINDOW_DAYS = 12.0        # last profile at most this long before the passage
PRE_MIN_LAG_DAYS = 1.0        # ... and at least this long before it (storm not yet over the float)
POST_WINDOW_DAYS = 10.0       # profiles at most this long after the passage
POST_BINS_DAYS = [(0.5, 5.5), (5.5, 10.5)]   # response pairs: first profile of a float in each bin
SURFACE_LAYER = (3.0, 10.0)   # layers used for the storm response summary
SUBSURFACE_LAYER = (30.0, 60.0)

LAYERS = [(3, 10), (10, 30), (30, 60), (60, 100), (100, 150)]
VARIABLES = ["temperature", "salinity", "density"]
UNITS = {"temperature": "°C", "salinity": "PSU", "density": "kg m$^{-3}$",
         "chlorophyll": "mg m$^{-3}$", "mld": "m"}
EARTH_RADIUS_KM = 6371.0


# ------------------------------------------------------------------ helpers
def load_track(csv_path: Path) -> pd.DataFrame:
    df = pd.read_csv(csv_path)
    out = pd.DataFrame({
        "time": pd.to_datetime(df["datetime_utc"], utc=True).dt.tz_localize(None),
        "lon": df["longitude"].astype(float), "lat": df["latitude"].astype(float)})
    return out.dropna().sort_values("time").drop_duplicates("time").reset_index(drop=True)


def haversine_km(lon1, lat1, lon2, lat2):
    lon1, lat1, lon2, lat2 = map(np.radians, (lon1, lat1, lon2, lat2))
    a = np.sin((lat2 - lat1) / 2) ** 2 + np.cos(lat1) * np.cos(lat2) * np.sin((lon2 - lon1) / 2) ** 2
    return 2 * EARTH_RADIUS_KM * np.arcsin(np.sqrt(a))


def erddap_csv(dataset: str, columns: list[str], constraints: list[str]) -> pd.DataFrame:
    query = ",".join(columns) + "".join("&" + urllib.parse.quote(c, safe="=!()") for c in constraints)
    url = f"{ERDDAP}/{dataset}.csv?{query}"
    r = requests.get(url, timeout=600, headers={"User-Agent": "argo-validation-script"})
    r.raise_for_status()
    return pd.read_csv(io.StringIO(r.text), skiprows=[1], dtype=str)   # row 1 = units


def mixed_layer_depth(rho: np.ndarray, z: np.ndarray) -> float:
    """First depth below the reference depth where density exceeds the reference by the threshold."""
    ok = np.isfinite(rho)
    if ok.sum() < 5 or z[ok][0] > MLD_REF_DEPTH_M:
        return np.nan
    zz, rr = z[ok], rho[ok]
    diff = rr - np.interp(MLD_REF_DEPTH_M, zz, rr)
    hit = np.flatnonzero((zz > MLD_REF_DEPTH_M) & (diff > MLD_DENSITY_THRESHOLD))
    if hit.size == 0:
        return np.nan
    i = hit[0]
    d0, d1 = diff[i - 1], diff[i]
    w = (MLD_DENSITY_THRESHOLD - d0) / (d1 - d0) if d1 != d0 else 0.0
    return float(zz[i - 1] + np.clip(w, 0, 1) * (zz[i] - zz[i - 1]))


def to_grid(depth_obs: np.ndarray, values: np.ndarray, grid: np.ndarray) -> np.ndarray:
    """Linear interpolation on the 4DMED depth grid, without extrapolation or wide gaps."""
    ok = np.isfinite(depth_obs) & np.isfinite(values)
    out = np.full(grid.shape, np.nan, dtype="float32")
    if ok.sum() < 2:
        return out
    order = np.argsort(depth_obs[ok])
    d, v = depth_obs[ok][order], values[ok][order]
    d, first = np.unique(d, return_index=True)
    v = v[first]
    if d.size < 2:
        return out
    j = np.clip(np.searchsorted(d, grid), 1, d.size - 1)
    inside = (grid >= d[0]) & (grid <= d[-1]) & ((d[j] - d[j - 1]) <= MAX_GAP_M)
    out[inside] = np.interp(grid[inside], d, v)
    return out


# ------------------------------------------------------------------ 1. fetch
def fetch_argo(track: pd.DataFrame, data_dir: Path) -> tuple[pd.DataFrame, pd.DataFrame]:
    core_file = data_dir / f"{STORM_NAME.lower()}_argo_core.csv.gz"
    bgc_file = data_dir / f"{STORM_NAME.lower()}_argo_bgc.csv.gz"
    if core_file.exists() and bgc_file.exists():
        return pd.read_csv(core_file, dtype=str), pd.read_csv(bgc_file, dtype=str)

    t0 = (track.time.min() - pd.Timedelta(days=DAYS_BEFORE)).strftime("%Y-%m-%dT%H:%M:%SZ")
    t1 = (track.time.max() + pd.Timedelta(days=DAYS_AFTER)).strftime("%Y-%m-%dT%H:%M:%SZ")
    where = [f"time>={t0}", f"time<={t1}",
             f"latitude>={track.lat.min() - BOX_MARGIN_DEG:.2f}", f"latitude<={track.lat.max() + BOX_MARGIN_DEG:.2f}",
             f"longitude>={track.lon.min() - BOX_MARGIN_DEG:.2f}", f"longitude<={track.lon.max() + BOX_MARGIN_DEG:.2f}",
             f"pres<={MAX_PRES_DBAR}"]
    meta = ["platform_number", "cycle_number", "direction", "time", "latitude", "longitude", "position_qc"]
    pres = ["pres", "pres_qc", "pres_adjusted", "pres_adjusted_qc"]
    print("downloading Argo core profiles ...")
    core = erddap_csv("ArgoFloats", meta + ["data_mode"] + pres + [
        "temp", "temp_qc", "temp_adjusted", "temp_adjusted_qc",
        "psal", "psal_qc", "psal_adjusted", "psal_adjusted_qc"], where)
    print("downloading BGC-Argo chlorophyll profiles ...")
    bgc = erddap_csv("ArgoFloats-synthetic-BGC", meta + pres + [
        "chla", "chla_qc", "chla_adjusted", "chla_adjusted_qc"], where + ["chla!=NaN"])
    data_dir.mkdir(parents=True, exist_ok=True)
    core.to_csv(core_file, index=False)
    bgc.to_csv(bgc_file, index=False)
    return core, bgc


# ------------------------------------------------------------------ 2. matchup
def _num(s):
    return pd.to_numeric(s, errors="coerce").to_numpy()


def _qc(values, flags, good):
    return np.where(flags.astype(str).str.strip().isin(good).to_numpy(), values, np.nan)


def grid_profiles(core: pd.DataFrame, bgc: pd.DataFrame, grid: np.ndarray) -> xr.Dataset:
    """Quality control and interpolation of the Argo profiles on the 4DMED depth grid."""
    core = core[core.position_qc.str.strip().isin(GOOD_QC)].copy()
    adjusted = core.data_mode.isin(["A", "D"]).to_numpy()      # delayed mode / adjusted in real time
    for name in ("pres", "temp", "psal"):
        val = np.where(adjusted, _num(core[f"{name}_adjusted"]), _num(core[name]))
        flag = pd.Series(np.where(adjusted, core[f"{name}_adjusted_qc"], core[f"{name}_qc"]), index=core.index)
        core[name + "_ok"] = _qc(val, flag, GOOD_QC)
    bgc = bgc[bgc.position_qc.str.strip().isin(GOOD_QC)].copy()
    bgc["pres_ok"] = _qc(_num(bgc.pres_adjusted), bgc.pres_adjusted_qc, GOOD_QC)
    bgc["chla_ok"] = _qc(_num(bgc.chla_adjusted), bgc.chla_adjusted_qc, GOOD_QC_CHL)

    key = ["platform_number", "cycle_number", "direction"]
    chl = {k: g for k, g in bgc.groupby(key)}
    rows, arrays = [], {v: [] for v in ("temperature", "salinity", "density", "chlorophyll")}
    for k, g in core.groupby(key):
        lat, lon = float(g.latitude.iloc[0]), float(g.longitude.iloc[0])
        p, t, sp = g.pres_ok.to_numpy(), g.temp_ok.to_numpy(), g.psal_ok.to_numpy()
        z = -gsw.z_from_p(p, lat)
        sa = gsw.SA_from_SP(sp, p, lon, lat)
        rho = gsw.sigma0(sa, gsw.CT_from_t(sa, t, p)) + 1000.0      # potential density, like 4DMED DS3D
        tg = to_grid(z, t, grid)
        if np.isfinite(tg).sum() < 10:
            continue
        cg = np.full(grid.shape, np.nan, dtype="float32")
        if k in chl:
            b = chl[k]
            cg = to_grid(-gsw.z_from_p(b.pres_ok.to_numpy(), lat), b.chla_ok.to_numpy(), grid)
        rows.append(dict(platform=k[0], cycle=int(k[1]), direction=k[2], data_mode=g.data_mode.iloc[0],
                         time=pd.Timestamp(g.time.iloc[0]).tz_localize(None), lat=lat, lon=lon))
        for name, arr in zip(arrays, (tg, to_grid(z, sp, grid), to_grid(z, rho, grid), cg)):
            arrays[name].append(arr)
    # BGC profiles without a core counterpart are ignored (none in practice: BGC floats carry a CTD)
    prof = pd.DataFrame(rows).sort_values(["time", "platform"]).reset_index(drop=True)
    order = pd.DataFrame(rows).reset_index().sort_values(["time", "platform"])["index"].to_numpy()
    ds = xr.Dataset({f"{name}_obs": (("profile", "depth"), np.stack(arr)[order]) for name, arr in arrays.items()},
                    coords={"profile": prof.index.values, "depth": grid})
    for c in prof.columns:
        ds = ds.assign_coords({c: ("profile", prof[c].values)})
    return ds


def add_track_geometry(ds: xr.Dataset, track: pd.DataFrame) -> xr.Dataset:
    """Distance to the track, and time lag relative to the closest approach of the storm centre."""
    d = haversine_km(ds.lon.values[:, None], ds.lat.values[:, None], track.lon.values[None], track.lat.values[None])
    i = d.argmin(1)
    passage = track.time.values[i]
    lag = (ds.time.values - passage) / np.timedelta64(1, "D")
    return ds.assign_coords(track_distance_km=("profile", d.min(1).astype("float32")),
                            passage_time=("profile", passage),
                            lag_days=("profile", lag.astype("float32")))


def add_cube_profiles(ds: xr.Dataset, workers: int = 8, retries: int = 5) -> xr.Dataset:
    """4DMED profile at the nearest pixel on the calendar day of every Argo profile.

    The cube is read without dask, one storage chunk column (7 days x 63 x 92 pixels) and one variable
    at a time, so that only the chunks that contain a profile are transferred (byte-range requests).
    """
    import time
    from concurrent.futures import ThreadPoolExecutor

    cube = xr.open_zarr(BIO_CUBE_URL, group=CUBE_LEVEL, chunks=None, decode_coords="all")
    ti = cube.get_index("time").get_indexer(pd.DatetimeIndex(ds.time.values).floor("D"))
    yi = cube.get_index("lat").get_indexer(ds.lat.values, method="nearest")
    xi = cube.get_index("lon").get_indexer(ds.lon.values, method="nearest")
    assert (ti >= 0).all(), "some profiles are outside the time coverage of the cube"
    layout = cube.attrs.get("storage_layout", {}).get("chunks", {"time": 7, "lat": 63, "lon": 92})
    groups = pd.DataFrame({"t": ti // layout["time"], "y": yi // layout["lat"], "x": xi // layout["lon"]})
    jobs = [(src, idx.to_numpy()) for src in CUBE_VARIABLES for _, idx in groups.groupby(["t", "y", "x"]).groups.items()]
    cube_depth = np.abs(cube.depth.values)
    order = np.array([int(np.argmin(np.abs(cube_depth - d))) for d in ds.depth.values])

    def read(job):
        src, idx = job
        sel = {d: xr.DataArray(v[idx], dims="p") for d, v in (("time", ti), ("lat", yi), ("lon", xi))}
        for attempt in range(retries):
            try:
                return src, idx, cube[src].isel(**sel).transpose("p", "depth").values[:, order]
            except Exception as err:            # network errors on the object storage are frequent
                if attempt == retries - 1:
                    raise
                print(f"  retry {attempt + 1} ({type(err).__name__})")
                time.sleep(2 + 3 * attempt)

    print(f"reading {len(ti)} 4DMED profiles from the remote cube ({len(jobs)} requests) ...")
    out = {src: np.full((len(ti), len(order)), np.nan, dtype="float32") for src in CUBE_VARIABLES}
    with ThreadPoolExecutor(workers) as pool:
        for n, (src, idx, values) in enumerate(pool.map(read, jobs), 1):
            out[src][idx] = values
            if n % 40 == 0:
                print(f"  {n}/{len(jobs)}")
    for src, name in CUBE_VARIABLES.items():
        ds[f"{name}_4dmed"] = (("profile", "depth"), out[src])
    ds = ds.assign_coords(
        cube_lat=("profile", cube.lat.values[yi]), cube_lon=("profile", cube.lon.values[xi]),
        pixel_distance_km=("profile", haversine_km(ds.lon.values, ds.lat.values,
                                                   cube.lon.values[xi], cube.lat.values[yi]).astype("float32")))
    return ds


def add_diagnostics(ds: xr.Dataset) -> xr.Dataset:
    z = ds.depth.values.astype(float)
    for src in ("obs", "4dmed"):
        rho = ds[f"density_{src}"].values
        ds[f"mld_{src}"] = ("profile", np.array([mixed_layer_depth(r, z) for r in rho], dtype="float32"))
    ds.attrs.update(
        title=f"Medicane {STORM_NAME}: Argo profiles and collocated 4DMED-Sea profiles",
        in_situ_source=f"{ERDDAP}/ArgoFloats and ArgoFloats-synthetic-BGC (Argo GDAC, Ifremer)",
        reconstruction_source=BIO_CUBE_URL,
        matchup="nearest 1/24 degree pixel, same calendar day (UTC)",
        density="potential density (sigma0 + 1000), TEOS-10, from Argo temperature and practical salinity",
        mld=f"density threshold {MLD_DENSITY_THRESHOLD} kg m-3 from {MLD_REF_DEPTH_M:g} m")
    return ds


def build_matchups(track: pd.DataFrame, data_dir: Path, out_dir: Path) -> xr.Dataset:
    file = out_dir / "matchups.nc"
    if file.exists():
        return xr.open_dataset(file).load()
    core, bgc = fetch_argo(track, data_dir)
    grid = np.arange(3.0, 151.0, 1.0, dtype="float32")
    ds = grid_profiles(core, bgc, grid)
    ds = add_track_geometry(ds, track)
    ds = add_cube_profiles(ds)
    # keep profiles over a valid 4DMED pixel (the reconstruction is masked near the coast)
    ds = ds.isel(profile=np.isfinite(ds.temperature_4dmed).any("depth").values)
    ds = add_diagnostics(ds)
    ds = ds.assign_coords(profile=np.arange(ds.sizes["profile"]))
    out_dir.mkdir(parents=True, exist_ok=True)
    ds.to_netcdf(file)
    return ds


# ------------------------------------------------------------------ 3. statistics
def error_stats(obs: np.ndarray, rec: np.ndarray) -> dict:
    ok = np.isfinite(obs) & np.isfinite(rec)
    n = int(ok.sum())
    if n < 3:
        return dict(n=n, bias=np.nan, rmse=np.nan, urmse=np.nan, mae=np.nan, r=np.nan, std_obs=np.nan, std_4dmed=np.nan)
    o, m = obs[ok].astype(float), rec[ok].astype(float)
    d = m - o
    r = np.corrcoef(o, m)[0, 1] if o.std() > 0 and m.std() > 0 else np.nan
    return dict(n=n, bias=d.mean(), rmse=np.sqrt((d ** 2).mean()), urmse=d.std(), mae=np.abs(d).mean(),
                r=r, std_obs=o.std(), std_4dmed=m.std())


def subsets(ds: xr.Dataset) -> dict[str, np.ndarray]:
    near = ds.track_distance_km.values <= NEAR_TRACK_KM
    lag = ds.lag_days.values
    return {
        "all": np.ones(ds.sizes["profile"], bool),
        "before": lag < 0,
        "after": lag >= 0,
        f"near (<{NEAR_TRACK_KM:g} km), before": near & (lag < 0),
        f"near (<{NEAR_TRACK_KM:g} km), 0-{POST_WINDOW_DAYS:g} d after": near & (lag >= 0) & (lag <= POST_WINDOW_DAYS),
        f"far (>{NEAR_TRACK_KM:g} km), 0-{POST_WINDOW_DAYS:g} d after": ~near & (lag >= 0) & (lag <= POST_WINDOW_DAYS),
    }


def compute_stats(ds: xr.Dataset) -> tuple[pd.DataFrame, pd.DataFrame]:
    z = ds.depth.values
    by_depth, summary = [], []
    for sname, sel in subsets(ds).items():
        sub = ds.isel(profile=sel)
        for var in VARIABLES + ["chlorophyll"]:
            o, m = sub[f"{var}_obs"].values, sub[f"{var}_4dmed"].values
            for k, depth in enumerate(z):
                by_depth.append(dict(subset=sname, variable=var, depth=float(depth), **error_stats(o[:, k], m[:, k])))
            for lo, hi in LAYERS + [(3, 150)]:
                lay = (z >= lo) & (z <= hi)
                n_prof = int((np.isfinite(o[:, lay]) & np.isfinite(m[:, lay])).any(1).sum())
                summary.append(dict(subset=sname, variable=var, layer=f"{lo}-{hi} m", n_profiles=n_prof,
                                    **error_stats(o[:, lay].ravel(), m[:, lay].ravel())))
        summary.append(dict(subset=sname, variable="mld", layer="-",
                            n_profiles=int((np.isfinite(sub.mld_obs) & np.isfinite(sub.mld_4dmed)).sum()),
                            **error_stats(sub.mld_obs.values, sub.mld_4dmed.values)))
    return pd.DataFrame(by_depth), pd.DataFrame(summary)


def layer_mean(a: np.ndarray, z: np.ndarray, layer, min_frac=0.6) -> np.ndarray:
    lay = (z >= layer[0]) & (z <= layer[1])
    ok = np.isfinite(a[..., lay])
    with np.errstate(invalid="ignore"):
        mean = np.nanmean(np.where(ok, a[..., lay], np.nan), axis=-1)
    return np.where(ok.mean(-1) >= min_frac, mean, np.nan)


def response_pairs(ds: xr.Dataset) -> tuple[pd.DataFrame, dict]:
    """Change between the last profile of a float before the storm and its profiles after it.

    The same difference is computed from the Argo profiles and from the collocated 4DMED profiles, so
    the float displacement between the two dates affects both in the same way.
    """
    z = ds.depth.values
    rows, profiles = [], {}
    for platform in np.unique(ds.platform.values):
        idx = np.flatnonzero(ds.platform.values == platform)
        idx = idx[np.argsort(ds.time.values[idx])]
        lag = ds.lag_days.values[idx]
        pre = idx[(lag <= -PRE_MIN_LAG_DAYS) & (lag >= -PRE_WINDOW_DAYS)]
        # one profile per float and per bin after the passage, so that floats which profile several
        # times a day do not dominate the statistics
        post = [idx[(lag >= lo) & (lag < hi)][:1] for lo, hi in POST_BINS_DAYS]
        post = np.concatenate(post) if post else np.array([], int)
        if pre.size == 0 or post.size == 0:
            continue
        i0 = pre[-1]
        for i1 in post:
            row = dict(platform=str(platform), time_before=ds.time.values[i0], time_after=ds.time.values[i1],
                       lag_before_days=float(ds.lag_days[i0]), lag_after_days=float(ds.lag_days[i1]),
                       track_distance_km=float(ds.track_distance_km[i1]),
                       drift_km=float(haversine_km(ds.lon[i0], ds.lat[i0], ds.lon[i1], ds.lat[i1])),
                       lat=float(ds.lat[i1]), lon=float(ds.lon[i1]), profile_before=int(i0), profile_after=int(i1))
            for src in ("obs", "4dmed"):
                t = ds[f"temperature_{src}"].values
                s = ds[f"salinity_{src}"].values
                row[f"dT_surface_{src}"] = float(layer_mean(t[i1], z, SURFACE_LAYER) - layer_mean(t[i0], z, SURFACE_LAYER))
                row[f"dT_subsurface_{src}"] = float(layer_mean(t[i1], z, SUBSURFACE_LAYER) - layer_mean(t[i0], z, SUBSURFACE_LAYER))
                row[f"dS_surface_{src}"] = float(layer_mean(s[i1], z, SURFACE_LAYER) - layer_mean(s[i0], z, SURFACE_LAYER))
                row[f"dMLD_{src}"] = float(ds[f"mld_{src}"][i1] - ds[f"mld_{src}"][i0])
                profiles[(len(rows), src)] = t[i1] - t[i0]
            rows.append(row)
    return pd.DataFrame(rows), profiles


# ------------------------------------------------------------------ 4. figures
def make_figures(ds, track, by_depth, summary, pairs, pair_profiles, fig_dir: Path, dpi=150):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    fig_dir.mkdir(parents=True, exist_ok=True)
    z = ds.depth.values
    C_OBS, C_REC = "#1b1b1b", "#d1495b"
    near_name = next(k for k in subsets(ds) if k.startswith("near") and "after" in k)

    def save(fig, name):
        fig.savefig(fig_dir / name, dpi=dpi, bbox_inches="tight")
        plt.close(fig)
        print("  figure:", fig_dir / name)

    # ---- 1. map of the matchups
    fig, ax = plt.subplots(figsize=(8.5, 6.5))
    sc = ax.scatter(ds.lon, ds.lat, c=ds.lag_days, cmap="RdBu_r", vmin=-20, vmax=20, s=22,
                    edgecolor="k", linewidth=0.3, zorder=3)
    has_chl = np.isfinite(ds.chlorophyll_obs).any("depth").values
    ax.scatter(ds.lon[has_chl], ds.lat[has_chl], s=90, facecolor="none", edgecolor="#2a9d8f", linewidth=1.4,
               zorder=4, label="with chlorophyll (BGC-Argo)")
    ax.plot(track.lon, track.lat, color="k", lw=2, zorder=2, label=f"{STORM_NAME} track")
    near = ds.track_distance_km.values <= NEAR_TRACK_KM
    ax.scatter(ds.lon[near], ds.lat[near], s=4, color="k", zorder=5, label=f"within {NEAR_TRACK_KM:g} km of the track")
    ax.set_aspect(1 / np.cos(np.radians(float(ds.lat.mean()))))
    ax.set_xlabel("longitude (°E)"); ax.set_ylabel("latitude (°N)")
    ax.set_title(f"Argo profiles collocated with 4DMED-Sea ({ds.sizes['profile']} profiles, "
                 f"{len(np.unique(ds.platform.values))} floats)")
    ax.grid(alpha=0.3); ax.legend(loc="lower left", fontsize=8)
    fig.colorbar(sc, ax=ax, label="days since the closest approach of the storm centre", shrink=0.85)
    save(fig, "01_matchup_map.png")

    # ---- 2. error statistics by depth
    fig, axes = plt.subplots(3, 3, figsize=(12, 12), sharey=True)
    styles = {"all": ("k", "-"), "near (<%g km), before" % NEAR_TRACK_KM: ("#2b6cb0", "-"), near_name: ("#d1495b", "-")}
    for i, var in enumerate(VARIABLES):
        for sname, (color, ls) in styles.items():
            t = by_depth[(by_depth.subset == sname) & (by_depth.variable == var)]
            n = int(summary[(summary.subset == sname) & (summary.variable == var) & (summary.layer == "3-150 m")].n_profiles.iloc[0])
            axes[i, 0].plot(t.bias, t.depth, color=color, ls=ls, label=f"{sname} (n={n})")
            axes[i, 1].plot(t.rmse, t.depth, color=color, ls=ls)
            axes[i, 2].plot(t.r, t.depth, color=color, ls=ls)
        t = by_depth[(by_depth.subset == "all") & (by_depth.variable == var)]
        axes[i, 1].plot(t.std_obs, t.depth, color="0.6", ls=":", label="std of the observations (all)")
        axes[i, 0].axvline(0, color="0.6", lw=0.8)
        axes[i, 0].set_ylabel("depth (m)")
        axes[i, 0].set_xlabel(f"{var} bias, 4DMED − Argo ({UNITS[var]})")
        axes[i, 1].set_xlabel(f"{var} RMSE ({UNITS[var]})")
        axes[i, 2].set_xlabel(f"{var} correlation"); axes[i, 2].set_xlim(None, 1)
        axes[i, 1].legend(fontsize=8)
    axes[0, 0].invert_yaxis(); axes[0, 0].legend(fontsize=7.5)
    for ax in axes.ravel():
        ax.grid(alpha=0.3)
    fig.suptitle(f"4DMED-Sea against Argo around Medicane {STORM_NAME}: errors by depth", y=0.995)
    fig.tight_layout()
    save(fig, "02_error_profiles.png")

    # ---- 3. scatter plots
    fig, axes = plt.subplots(1, 3, figsize=(15, 4.8))
    depth2d = np.broadcast_to(z, ds.temperature_obs.shape)
    for ax, var in zip(axes, VARIABLES):
        o, m = ds[f"{var}_obs"].values.ravel(), ds[f"{var}_4dmed"].values.ravel()
        ok = np.isfinite(o) & np.isfinite(m)
        sc = ax.scatter(o[ok], m[ok], c=depth2d.ravel()[ok], s=2, cmap="viridis_r", rasterized=True)
        lim = [min(o[ok].min(), m[ok].min()), max(o[ok].max(), m[ok].max())]
        ax.plot(lim, lim, color="k", lw=0.8)
        s = error_stats(o, m)
        ax.set_title(f"{var}: bias {s['bias']:+.3f}, RMSE {s['rmse']:.3f} {UNITS[var]}, r {s['r']:.3f}", fontsize=10)
        ax.set_xlabel(f"Argo ({UNITS[var]})"); ax.set_ylabel(f"4DMED-Sea ({UNITS[var]})")
        ax.grid(alpha=0.3)
    fig.colorbar(sc, ax=axes, label="depth (m)", shrink=0.9)
    save(fig, "03_scatter.png")

    # ---- 4. mixed-layer depth
    fig, axes = plt.subplots(1, 2, figsize=(12, 4.6))
    ok = np.isfinite(ds.mld_obs.values) & np.isfinite(ds.mld_4dmed.values)
    sc = axes[0].scatter(ds.mld_obs[ok], ds.mld_4dmed[ok], c=ds.lag_days[ok], cmap="RdBu_r", vmin=-20, vmax=20,
                         s=14 + 30 * near[ok], edgecolor="k", linewidth=0.3)
    lim = [8, float(max(ds.mld_obs[ok].max(), ds.mld_4dmed[ok].max())) + 3]
    axes[0].plot(lim, lim, color="k", lw=0.8)
    s = error_stats(ds.mld_obs.values, ds.mld_4dmed.values)
    axes[0].set_title(f"mixed-layer depth: bias {s['bias']:+.1f} m, RMSE {s['rmse']:.1f} m, r {s['r']:.2f} (n={s['n']})", fontsize=10)
    axes[0].set_xlabel("Argo (m)"); axes[0].set_ylabel("4DMED-Sea (m)")
    fig.colorbar(sc, ax=axes[0], label="days since closest approach (large dots: near the track)")
    for src, color in (("obs", C_OBS), ("4dmed", C_REC)):
        axes[1].scatter(ds.lag_days[near], ds[f"mld_{src}"][near], s=16, color=color, alpha=0.7,
                        label="Argo" if src == "obs" else "4DMED-Sea")
    axes[1].axvline(0, color="0.5", lw=0.8)
    axes[1].set_xlabel("days since the closest approach of the storm centre"); axes[1].set_ylabel("mixed-layer depth (m)")
    axes[1].set_title(f"profiles within {NEAR_TRACK_KM:g} km of the track", fontsize=10)
    axes[1].invert_yaxis(); axes[1].legend()
    for ax in axes:
        ax.grid(alpha=0.3)
    fig.tight_layout()
    save(fig, "04_mixed_layer_depth.png")

    # ---- 5. storm response: change after - before, Argo against 4DMED
    if len(pairs):
        fig, axes = plt.subplots(1, 3, figsize=(16, 4.8), layout="constrained")
        panels = [("dT_surface", f"temperature change, {SURFACE_LAYER[0]:g}-{SURFACE_LAYER[1]:g} m (°C)"),
                  ("dT_subsurface", f"temperature change, {SUBSURFACE_LAYER[0]:g}-{SUBSURFACE_LAYER[1]:g} m (°C)"),
                  ("dMLD", "mixed-layer depth change (m)")]
        for ax, (name, label) in zip(axes, panels):
            o, m = pairs[f"{name}_obs"].values, pairs[f"{name}_4dmed"].values
            ok = np.isfinite(o) & np.isfinite(m)
            sc = ax.scatter(o[ok], m[ok], c=pairs.track_distance_km[ok], cmap="viridis_r", vmin=0, vmax=400,
                            s=40, edgecolor="k", linewidth=0.3)
            lim = [min(o[ok].min(), m[ok].min()) - 0.2, max(o[ok].max(), m[ok].max()) + 0.2]
            ax.plot(lim, lim, color="k", lw=0.8); ax.axhline(0, color="0.6", lw=0.6); ax.axvline(0, color="0.6", lw=0.6)
            s = error_stats(o, m)
            slope = np.polyfit(o[ok], m[ok], 1)[0] if ok.sum() > 2 else np.nan
            ax.set_title(f"{label}\nr {s['r']:.2f}, slope {slope:.2f}, RMSE {s['rmse']:.2f} (n={s['n']})", fontsize=10)
            ax.set_xlabel("Argo: after − before"); ax.set_ylabel("4DMED-Sea: after − before")
            ax.grid(alpha=0.3)
        fig.colorbar(sc, ax=axes, label="distance to the track (km)", shrink=0.9)
        save(fig, "05_storm_response_scatter.png")

        # ---- 6. vertical structure of the response near the track
        sel = pairs[pairs.track_distance_km <= NEAR_TRACK_KM].sort_values("track_distance_km")
        if len(sel):
            ncol = min(len(sel), 6)
            nrow = int(np.ceil(len(sel) / ncol))
            fig, axes = plt.subplots(nrow, ncol, figsize=(2.7 * ncol, 4.2 * nrow), sharey=True, sharex=True, squeeze=False)
            for ax, (j, row) in zip(axes.ravel(), sel.iterrows()):
                ax.plot(pair_profiles[(j, "obs")], z, color=C_OBS, label="Argo")
                ax.plot(pair_profiles[(j, "4dmed")], z, color=C_REC, label="4DMED-Sea")
                ax.axvline(0, color="0.6", lw=0.8)
                ax.set_title(f"float {row.platform}\n{row.track_distance_km:.0f} km, "
                             f"{row.lag_before_days:+.1f} → {row.lag_after_days:+.1f} d", fontsize=8.5)
                ax.grid(alpha=0.3)
            for ax in axes.ravel()[len(sel):]:
                ax.axis("off")
            axes[0, 0].invert_yaxis(); axes[0, 0].legend(fontsize=8)
            for ax in axes[:, 0]:
                ax.set_ylabel("depth (m)")
            for ax in axes[-1]:
                ax.set_xlabel("ΔT (°C)")
            fig.suptitle(f"Temperature change after − before the passage of {STORM_NAME}, "
                         f"floats within {NEAR_TRACK_KM:g} km of the track", y=1.0)
            fig.tight_layout()
            save(fig, "06_storm_response_profiles.png")

    # ---- 7. time-depth sections at the floats closest to the track
    closest = (pd.DataFrame({"platform": ds.platform.values, "d": ds.track_distance_km.values,
                             "lag": ds.lag_days.values})
               .query("lag >= -3 and lag <= @POST_WINDOW_DAYS").groupby("platform").d.min().sort_values())
    counts = pd.Series(ds.platform.values).value_counts()
    chosen = [p for p in closest.index if counts[p] >= 5][:4]
    if chosen:
        import matplotlib.dates as mdates
        fig, axes = plt.subplots(len(chosen), 3, figsize=(15, 3.4 * len(chosen)), sharey=True, sharex=True,
                                 squeeze=False, layout="constrained")
        for row_axes, platform in zip(axes, chosen):
            sub = ds.isel(profile=ds.platform.values == platform).sortby("time")
            t = sub.time.values
            vmin = float(np.nanmin(sub.temperature_obs)); vmax = float(np.nanmax(sub.temperature_obs))
            for ax, field, title in zip(row_axes[:2], (sub.temperature_obs, sub.temperature_4dmed), ("Argo", "4DMED-Sea")):
                pm = ax.pcolormesh(t, z, field.values.T, cmap="turbo", vmin=vmin, vmax=vmax, shading="nearest")
                ax.plot(t, sub[f"mld_{'obs' if title == 'Argo' else '4dmed'}"], color="w", lw=1.2)
                ax.set_title(f"{title} temperature (°C), float {platform} "
                             f"({closest[platform]:.0f} km from the track)", fontsize=9)
            fig.colorbar(pm, ax=row_axes[:2].tolist(), pad=0.01)
            diff = (sub.temperature_4dmed - sub.temperature_obs).values.T
            pm = row_axes[2].pcolormesh(t, z, diff, cmap="RdBu_r", vmin=-3, vmax=3, shading="nearest")
            row_axes[2].set_title("4DMED-Sea − Argo (°C)", fontsize=9)
            fig.colorbar(pm, ax=row_axes[2], pad=0.01)
            passage = sub.passage_time.values[np.argmin(sub.track_distance_km.values)]
            for ax in row_axes:
                ax.axvline(passage, color="k", ls="--", lw=1)
                ax.xaxis.set_major_formatter(mdates.ConciseDateFormatter(ax.xaxis.get_major_locator()))
            row_axes[0].set_ylabel("depth (m)")
        axes[0, 0].invert_yaxis()
        fig.suptitle("Temperature along the floats closest to the track (white: mixed-layer depth, dashed: storm passage)")
        save(fig, "07_float_sections.png")

    # ---- 8. chlorophyll
    bg = ds.isel(profile=has_chl)
    if bg.sizes["profile"]:
        floats = np.unique(bg.platform.values)
        fig, axes = plt.subplots(1, len(floats) + 1, figsize=(4.2 * (len(floats) + 1), 5), sharey=True, squeeze=False)
        axes = axes[0]
        for ax, platform in zip(axes, floats):
            sub = bg.isel(profile=bg.platform.values == platform).sortby("time")
            for k in range(sub.sizes["profile"]):
                alpha = 0.25 + 0.75 * k / max(sub.sizes["profile"] - 1, 1)
                ax.plot(sub.chlorophyll_obs[k], z, color=C_OBS, alpha=alpha, lw=1)
                ax.plot(sub.chlorophyll_4dmed[k], z, color=C_REC, alpha=alpha, lw=1)
            ax.plot([], [], color=C_OBS, label="BGC-Argo"); ax.plot([], [], color=C_REC, label="4DMED-Sea")
            ax.set_title(f"float {platform}: {sub.sizes['profile']} profiles\n"
                         f"{float(sub.track_distance_km.min()):.0f}-{float(sub.track_distance_km.max()):.0f} km from the track "
                         "(darker = later)", fontsize=9)
            ax.set_xlabel("chlorophyll-a (mg m$^{-3}$)"); ax.grid(alpha=0.3)
        t = by_depth[(by_depth.subset == "all") & (by_depth.variable == "chlorophyll")]
        axes[-1].plot(t.bias, t.depth, color="k", label="bias (4DMED − Argo)")
        axes[-1].plot(t.rmse, t.depth, color=C_REC, label="RMSE")
        axes[-1].plot(t.std_obs, t.depth, color="0.6", ls=":", label="std of the observations")
        axes[-1].axvline(0, color="0.6", lw=0.8); axes[-1].grid(alpha=0.3)
        axes[-1].set_xlabel("chlorophyll-a (mg m$^{-3}$)"); axes[-1].set_title("all BGC profiles", fontsize=9)
        axes[0].invert_yaxis(); axes[0].set_ylabel("depth (m)"); axes[0].legend(fontsize=8); axes[-1].legend(fontsize=8)
        fig.tight_layout()
        save(fig, "08_chlorophyll.png")


# ------------------------------------------------------------------ main
def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--steps", nargs="+", default=["matchup", "stats", "figures"],
                        choices=["matchup", "stats", "figures"])
    parser.add_argument("--data-dir", type=Path, default=Path("data/insitu"))
    parser.add_argument("--out-dir", type=Path, default=Path("outputs") / STORM_NAME.lower() / "validation")
    args = parser.parse_args()

    track = load_track(TRACK_CSV)
    ds = build_matchups(track, args.data_dir, args.out_dir)
    print(f"{ds.sizes['profile']} matchups, {len(np.unique(ds.platform.values))} floats, "
          f"{pd.Timestamp(ds.time.values.min()):%Y-%m-%d} to {pd.Timestamp(ds.time.values.max()):%Y-%m-%d}")

    by_depth, summary = compute_stats(ds)
    pairs, pair_profiles = response_pairs(ds)
    if "stats" in args.steps:
        by_depth.to_csv(args.out_dir / "stats_by_depth.csv", index=False, float_format="%.5g")
        summary.to_csv(args.out_dir / "stats_summary.csv", index=False, float_format="%.5g")
        pairs.to_csv(args.out_dir / "storm_response_pairs.csv", index=False, float_format="%.5g")
        with pd.option_context("display.width", 200, "display.max_rows", 200, "display.float_format", "{:.3f}".format):
            print(summary[summary.layer.isin(["3-150 m", "-"])].to_string(index=False))
    if "figures" in args.steps:
        make_figures(ds, track, by_depth, summary, pairs, pair_profiles, args.out_dir / "figures")


if __name__ == "__main__":
    main()
