"""
export_validation.py - convert the in situ validation of one storm into the files read by the
"Validation" tab of the web dashboard.

Input  (written by validation/validate_insitu.py), e.g. outputs/ianos/validation/:
    matchups.nc                Argo profiles and collocated 4DMED-Sea profiles
    stats_by_depth.csv         error statistics by depth and subset
    stats_summary.csv          error statistics by layer and subset
    storm_response_pairs.csv   change after - before the storm, Argo and 4DMED

Output, e.g. dashboard/data/ianos/:
    validation.json            profile list, statistics, before/after pairs
    validation.bin.gz          [field, profile, depth] float32 (NaN = missing); fields in the order
                               of validation.json "fields"

Usage
    python dashboard/export_validation.py outputs/ianos
"""
from __future__ import annotations

import argparse
import gzip
import json
from pathlib import Path

import numpy as np
import pandas as pd
import xarray as xr

# key -> (label, units, digits)
VARIABLES = {
    "temperature": ("Temperature", "°C", 2),
    "salinity": ("Salinity", "PSU", 2),
    "density": ("Density", "kg m⁻³", 2),
    "chlorophyll": ("Chlorophyll-a", "mg m⁻³", 3),
}
# name of the before/after change -> (label, units)
RESPONSES = {
    "dT_surface": ("ΔT, 3–10 m", "°C"),
    "dT_subsurface": ("ΔT, 30–60 m", "°C"),
    "dMLD": ("Δ mixed-layer depth", "m"),
}


def clean(values, digits=4):
    """Rounded list with None for missing values (valid JSON)."""
    return [None if not np.isfinite(v) else round(float(v), digits) for v in np.asarray(values, dtype=float)]


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("storm_dir", type=Path, help="e.g. outputs/ianos")
    parser.add_argument("--out", type=Path, default=Path(__file__).parent / "data")
    args = parser.parse_args()

    src = args.storm_dir / "validation"
    out = args.out / args.storm_dir.name.lower()
    out.mkdir(parents=True, exist_ok=True)
    ds = xr.open_dataset(src / "matchups.nc").load()
    by_depth = pd.read_csv(src / "stats_by_depth.csv")
    summary = pd.read_csv(src / "stats_summary.csv")
    pairs = pd.read_csv(src / "storm_response_pairs.csv")

    fields = [f"{var}_{source}" for var in VARIABLES for source in ("obs", "4dmed")]
    cube = np.stack([ds[f].values.astype("<f4") for f in fields])
    (out / "validation.bin.gz").write_bytes(gzip.compress(cube.tobytes(), 6, mtime=0))

    subsets = list(dict.fromkeys(by_depth.subset))
    stats = {}
    for subset in subsets:
        stats[subset] = {}
        for var in VARIABLES:
            t = by_depth[(by_depth.subset == subset) & (by_depth.variable == var)].sort_values("depth")
            s = summary[(summary.subset == subset) & (summary.variable == var) & (summary.layer == "3-150 m")].iloc[0]
            stats[subset][var] = {
                "n_profiles": int(s.n_profiles), "bias": clean([s.bias])[0], "rmse": clean([s.rmse])[0], "r": clean([s.r], 3)[0],
                "bias_z": clean(t.bias), "rmse_z": clean(t.rmse), "std_obs_z": clean(t.std_obs),
            }
        s = summary[(summary.subset == subset) & (summary.variable == "mld")].iloc[0]
        stats[subset]["mld"] = {"n_profiles": int(s.n_profiles), "bias": clean([s.bias], 1)[0],
                                "rmse": clean([s.rmse], 1)[0], "r": clean([s.r], 2)[0]}

    has_chl = np.isfinite(ds.chlorophyll_obs).any("depth").values
    has_sal = np.isfinite(ds.salinity_obs).any("depth").values
    meta = {
        "source": "Argo GDAC (Ifremer ERDDAP): core and BGC profiles",
        "matchup": ds.attrs.get("matchup", ""),
        "fields": fields,
        "depths": [float(d) for d in ds.depth.values],
        "variables": {k: {"label": v[0], "units": v[1], "digits": v[2]} for k, v in VARIABLES.items()},
        "profiles": {
            "n": int(ds.sizes["profile"]),
            "platform": [str(p) for p in ds.platform.values],
            "cycle": [int(c) for c in ds.cycle.values],
            "time": [str(t)[:16] for t in ds.time.values.astype("datetime64[m]")],
            "lat": clean(ds.lat), "lon": clean(ds.lon),
            "dist": clean(ds.track_distance_km, 1), "lag": clean(ds.lag_days, 2),
            "mld_obs": clean(ds.mld_obs, 1), "mld_4dmed": clean(ds.mld_4dmed, 1),
            "has_sal": [bool(b) for b in has_sal], "has_chl": [bool(b) for b in has_chl],
        },
        "subsets": subsets,
        "stats": stats,
        "responses": {k: {"label": v[0], "units": v[1]} for k, v in RESPONSES.items()},
        "pairs": {
            "n": len(pairs),
            "platform": [str(p) for p in pairs.platform],
            "before": [int(i) for i in pairs.profile_before], "after": [int(i) for i in pairs.profile_after],
            "dist": clean(pairs.track_distance_km, 1),
            "lag_before": clean(pairs.lag_before_days, 2), "lag_after": clean(pairs.lag_after_days, 2),
            **{f"{k}_{s}": clean(pairs[f"{k}_{s}"], 3) for k in RESPONSES for s in ("obs", "4dmed")},
        },
    }
    (out / "validation.json").write_text(json.dumps(meta, separators=(",", ":"), allow_nan=False))
    size = sum((out / f).stat().st_size for f in ("validation.json", "validation.bin.gz")) / 1e6
    print(f"{meta['profiles']['n']} profiles, {len(pairs)} before/after pairs -> {out} ({size:.1f} MB)")


if __name__ == "__main__":
    main()
