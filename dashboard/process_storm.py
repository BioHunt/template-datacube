"""
process_storm.py - run Sections 0-1 of the notebook for another storm, without opening Jupyter.

It executes the code cells of Earth_Hackathon_2026_FINAL_for_cwl.ipynb from the configuration down to
"1.4 Storage of the results" with STORM_NAME and TRACK_CSV replaced, so the products in
outputs/<storm>/ are computed by exactly the same code as the notebook. Figures are skipped.

The track may be in either format found in data/medicanes/:
    datetime_utc, longitude, latitude[, pressure]      (high_res_track)
    time (YYYYMMDDHH), pres, lon, lat                  (low_res_track)

Usage (from the repository root; downloads from the remote datacubes)
    python dashboard/process_storm.py Apollo data/medicanes/low_res_track/Apollo.csv
    python dashboard/export_data.py outputs/apollo          # then add it to the dashboard

The 4DMED cube covers 2016-01-01 to 2022-08-01: later storms cannot be processed.
"""
from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path

import aiohttp
import fsspec
import matplotlib

matplotlib.use("Agg")
import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
NOTEBOOK = ROOT / "Earth_Hackathon_2026_FINAL_for_cwl.ipynb"
LAST_CELL_MARK = "run_config.json"          # the storage cell (Section 1.4) is the last one executed
SKIP_MARKS = ("quicklook_track",)           # figure-only cells


def patient_downloads(cache: Path, tries: int = 6) -> None:
    """Make the cube downloads survive a slow or unstable link.

    The shards are large (tens of MB): the default 5-minute HTTP timeout is too short, and a dropped
    connection would otherwise fail the whole extraction. Every request is retried, and what has been
    received is kept in `cache`, so running the script again resumes instead of starting over.
    """
    import asyncio
    import hashlib
    from fsspec.implementations.http import HTTPFileSystem

    for proto in ("http", "https"):
        fsspec.config.conf[proto] = {"client_kwargs": {"timeout": aiohttp.ClientTimeout(total=None, sock_read=300)}}
    if getattr(HTTPFileSystem, "_patient", False):
        return
    cache.mkdir(parents=True, exist_ok=True)
    plain = HTTPFileSystem._cat_file

    async def cat_file(self, url, start=None, end=None, **kw):
        f = cache / hashlib.sha1(f"{url}|{start}|{end}".encode()).hexdigest()
        if f.exists():
            return f.read_bytes()
        for attempt in range(1, tries + 1):
            try:
                data = await plain(self, url, start=start, end=end, **kw)
                break
            except FileNotFoundError:                   # a chunk that does not exist is a normal answer
                raise
            except (asyncio.TimeoutError, OSError, aiohttp.ClientError) as err:
                if attempt == tries:
                    raise
                print(f"\n    {type(err).__name__} on {url.rsplit('/', 3)[-3:]}, retry {attempt}", flush=True)
                await asyncio.sleep(3 * attempt)
        tmp = f.with_suffix(f".{id(data)}.tmp")
        tmp.write_bytes(data)
        tmp.replace(f)
        return data

    HTTPFileSystem._cat_file = cat_file
    HTTPFileSystem._patient = True


def normalise_track(csv: Path, out: Path) -> Path:
    """Write the track in the notebook's format (datetime_utc, longitude, latitude[, pressure])."""
    df = pd.read_csv(csv)
    cols = {c.lower().strip(): c for c in df.columns}
    if "datetime_utc" in cols:
        return csv
    t = pd.to_datetime(df[cols["time"]].astype(str), format="%Y%m%d%H", utc=True)
    new = pd.DataFrame({"datetime_utc": t.dt.strftime("%Y-%m-%dT%H:%M:%SZ"),
                        "longitude": df[cols["lon"]], "latitude": df[cols["lat"]]})
    if "pres" in cols:
        new["pressure"] = df[cols["pres"]]
    out.parent.mkdir(parents=True, exist_ok=True)
    new.to_csv(out, index=False)
    return out


def run(storm: str, track_csv: Path, workers: int = 4) -> None:
    out_dir = ROOT / "outputs" / storm.lower()
    cache = out_dir / ".download_cache"
    patient_downloads(cache)
    track = normalise_track(track_csv, out_dir / f"{storm.lower()}_track_input.csv")
    cells = [c for c in json.loads(NOTEBOOK.read_text())["cells"] if c["cell_type"] == "code"]
    env: dict = {"__name__": "__main__"}
    for n, cell in enumerate(cells):
        src = "".join(cell["source"])
        if any(m in src for m in SKIP_MARKS):
            continue
        src = "\n".join(l for l in src.splitlines() if not l.lstrip().startswith(("%", "!")))
        print(f"--- cell {n} ---", flush=True)
        for attempt in range(1, 4):                     # a dropped connection fails the whole cell: run it again
            try:
                exec(compile(src, f"<notebook cell {n}>", "exec"), env)
                break
            except (TimeoutError, OSError, aiohttp.ClientError) as err:
                if attempt == 3:
                    raise
                print(f"    cell {n}: {type(err).__name__}, retry {attempt}", flush=True)
        if n == 0:                                      # the configuration cell: override the case study
            env.update(STORM_NAME=storm, TRACK_CSV=track, DASK_NUM_WORKERS=workers)
        if LAST_CELL_MARK in src:
            break
    shutil.rmtree(cache, ignore_errors=True)            # the products are written: the raw pieces can go


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("storm", help="storm name, e.g. Apollo")
    ap.add_argument("track_csv", type=Path, help="track file")
    ap.add_argument("--workers", type=int, default=4, help="parallel downloads (default 4; the notebook uses 16)")
    args = ap.parse_args()
    import os
    os.chdir(ROOT)
    run(args.storm, args.track_csv.resolve(), args.workers)
