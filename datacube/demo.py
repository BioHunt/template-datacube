"""A small synthetic ocean cube, to try the viewer without any data. NOT real data.

A warm, stratified upper ocean with a deep chlorophyll maximum and islands, crossed by a storm
whose path is given: the water it passes over cools at the surface, mixes deeper, freshens and
blooms, then slowly recovers.
"""
from __future__ import annotations

import numpy as np
import pandas as pd
import xarray as xr


def demo_dataset(days: int = 40, seed: int = 4) -> tuple[xr.Dataset, dict]:
    rng = np.random.default_rng(seed)
    lon = np.arange(-52.0, -12.0, 0.25)                           # open North Atlantic: the fake islands
    lat = np.arange(24.0, 42.01, 0.25)                             # do not sit on real coasts
    depth = np.concatenate([np.arange(0, 50, 5), np.arange(50, 150, 10), np.arange(150, 301, 25)]).astype(float)
    time = pd.date_range("2024-09-01", periods=days, freq="D")
    LO, LA = np.meshgrid(lon, lat)

    # land: a few made-up islands
    land = np.zeros(LO.shape, bool)
    for cx, cy, rx, ry in [(-41.0, 36.5, 1.2, 0.6), (-33.5, 30.0, 0.8, 1.3), (-26.0, 37.8, 1.6, 0.5),
                           (-19.5, 28.5, 0.9, 0.9), (-46.5, 28.0, 0.6, 0.4)]:
        land |= ((LO - cx) / rx) ** 2 + ((LA - cy) / ry) ** 2 < 1

    # storm path: hourly positions from day 12 to day 17
    tt = pd.date_range(time[0] + pd.Timedelta(days=12), time[0] + pd.Timedelta(days=17), freq="h")
    s = np.linspace(0, 1, tt.size)
    plon = -48 + 30 * s + 1.5 * np.sin(6 * s)
    plat = 27 + 9 * np.sin(np.pi * 0.8 * s) + 1.5 * s
    days_since = (tt - time[0]).total_seconds().values / 86400

    # passage day and distance to the path of every cell
    d2 = ((LO[..., None] - plon) * np.cos(np.radians(LA[..., None]))) ** 2 + (LA[..., None] - plat) ** 2
    k = d2.argmin(-1)
    dist = np.sqrt(d2.min(-1)) * 111.0                             # km
    passage = days_since[k]
    footprint = np.exp(-(dist / 120.0) ** 2)

    z = depth[:, None, None]
    nt = time.size
    temp = np.empty((nt, depth.size, lat.size, lon.size), "float32")
    sal, chl = np.empty_like(temp), np.empty_like(temp)
    eddies = rng.normal(0, 1, (6, 4))
    for i, day in enumerate(np.arange(nt, dtype=float)):
        sst = 26.0 - 0.38 * (LA - 24) - 0.03 * (LO + 52) - 0.05 * day
        for a, b, c, d in eddies:                                  # drifting mesoscale eddies
            ex, ey = -32 + 10 * a + 0.05 * day * c, 33 + 3 * b + 0.03 * day * d
            sst = sst + 0.8 * np.sign(a) * np.exp(-((LO - ex) ** 2 + (LA - ey) ** 2) / 1.2)
        age = day - passage
        hit = np.where(age >= 0, footprint * np.exp(-np.clip(age, 0, None) / 9.0), 0.0)
        mld = 18 + 45 * hit                                        # mixed layer deepened by the storm
        cool = 3.2 * hit
        t_surf = sst - cool
        t = 14.0 + (t_surf - 14.0) * np.where(z <= mld, 1.0, np.exp(-(z - mld) / 35.0))
        t = t + 0.6 * hit * np.exp(-((z - mld - 15) / 20.0) ** 2)  # subsurface warming below the mixed layer
        temp[i] = t
        sal[i] = 36.2 + 0.4 * np.exp(-((LA - 30) / 6) ** 2) - 0.25 * hit * (z <= mld) - 0.3 * (1 - np.exp(-z / 150.0))
        dcm = 70 - 25 * hit
        c = 0.04 + 0.35 * np.exp(-((z - dcm) / 18.0) ** 2) + 0.4 * hit * np.exp(-z / 40.0) * (age < 8)
        chl[i] = c * np.exp(0.06 * (LA - 33))
    mask = land[None, None]
    temp[:, :] = np.where(mask, np.nan, temp)
    sal[:, :] = np.where(mask, np.nan, sal)
    chl[:, :] = np.where(mask, np.nan, chl)
    # the deep levels end on the shelves near the coasts
    from scipy.ndimage import distance_transform_edt
    shore = distance_transform_edt(~land) * 25.0                   # km to the coast
    bottom = np.clip(shore * 4, 20, 4000)
    below = z[None] > bottom[None, None]
    for a in (temp, sal, chl):
        a[np.broadcast_to(below, a.shape)] = np.nan

    dims = ("time", "depth", "lat", "lon")
    ds = xr.Dataset(
        {
            "temperature": (dims, temp, {"long_name": "Temperature", "units": "°C"}),
            "salinity": (dims, sal, {"long_name": "Salinity", "units": "PSU"}),
            "chlorophyll": (dims, chl, {"long_name": "Chlorophyll-a", "units": "mg m⁻³"}),
        },
        coords={
            "time": time,
            "depth": ("depth", depth, {"units": "m", "positive": "down", "long_name": "Depth", "standard_name": "depth"}),
            "lat": ("lat", lat, {"units": "degrees_north"}),
            "lon": ("lon", lon, {"units": "degrees_east"}),
        },
        attrs={"title": "Synthetic storm wake (demo, not real data)",
               "summary": "Analytic ocean fields crossed by a storm: surface cooling, deeper mixing, "
                          "freshening and a bloom along its path. For trying the viewer only.",
               "source": "datacube.demo (synthetic)"},
    )
    path = {"name": "Storm path", "lon": np.round(plon, 4).tolist(), "lat": np.round(plat, 4).tolist(),
            "t": [t.strftime("%Y-%m-%dT%H:%M:%SZ") for t in tt]}
    return ds, path
