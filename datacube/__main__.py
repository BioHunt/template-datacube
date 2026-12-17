"""Command line of the datacube package.

    python -m datacube inspect data/sst.nc
    python -m datacube build data/sst.nc --id sst --variables analysed_sst --bbox -6,30,37,46
    python -m datacube build "data/argo/*.csv" --id argo --res 0.5 --time-freq W
    python -m datacube demo
    python -m datacube list
    python -m datacube remove sst
    python -m datacube serve                # http://localhost:8000
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from . import DEFAULT_OUT, build_cube, build_demo, inspect, list_cubes, remove_cube


def _floats(text: str | None, n: int):
    if not text:
        return None
    parts = [p.strip() for p in text.split(",")]
    if len(parts) != n:
        raise argparse.ArgumentTypeError(f"expected {n} comma-separated values, got {text!r}")
    return [float(p) for p in parts]


def _pair(text: str | None):
    if not text:
        return None
    a, _, b = text.partition(",")
    return (a.strip() or None, b.strip() or None)


def _list(text: str | None):
    return [p.strip() for p in text.split(",") if p.strip()] if text else None


def _mapping(text: str | None):
    return dict(p.split("=", 1) for p in _list(text)) if text else None


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="python -m datacube", description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT, help=f"viewer data folder (default {DEFAULT_OUT})")
    sub = ap.add_subparsers(dest="cmd", required=True)

    def source_args(p):
        p.add_argument("source", nargs="+", help="file, URL or glob (NetCDF, Zarr, GRIB, GeoTIFF, CSV/Parquet)")
        p.add_argument("--group", help="Zarr/NetCDF group (e.g. a GeoZarr multiscale level)")
        p.add_argument("--engine", help="xarray engine (netcdf4, h5netcdf, zarr, cfgrib...)")
        p.add_argument("--lon", dest="lon_dim", help="name of the longitude dimension")
        p.add_argument("--lat", dest="lat_dim", help="name of the latitude dimension")
        p.add_argument("--time-dim", help="name of the time dimension")
        p.add_argument("--z-dim", help="name of the vertical dimension")
        g = p.add_argument_group("tables of points (CSV, Parquet)")
        g.add_argument("--res", type=float, help="grid step in degrees")
        g.add_argument("--time-freq", help="time bins: h, D, W, MS, YS...")
        g.add_argument("--z-bins", type=int, help="number of vertical bins")
        g.add_argument("--columns", help="value columns to grid, comma-separated")

    p = sub.add_parser("inspect", help="what a source holds")
    source_args(p)

    p = sub.add_parser("build", help="source -> cube -> viewer files")
    source_args(p)
    p.add_argument("--id", required=True, help="cube id (letters, digits, - and _)")
    p.add_argument("--title")
    p.add_argument("--description")
    p.add_argument("--variables", help="variables to keep, comma-separated")
    p.add_argument("--bbox", help="west,south,east,north")
    p.add_argument("--time", help="start,end (dates, or indices if the time axis has no dates)")
    p.add_argument("--z", help="min,max of the vertical axis")
    p.add_argument("--crs", help="CRS of a projected grid without CRS metadata, e.g. EPSG:32631")
    p.add_argument("--max-cells", type=int, default=500, help="cells along lon and lat (default 500)")
    p.add_argument("--max-levels", type=int, default=100)
    p.add_argument("--max-times", type=int, default=366)
    p.add_argument("--max-voxels", type=float, default=40e6, help="values per variable (default 40e6)")
    p.add_argument("--coarsen", choices=["stride", "mean"], default="stride")
    p.add_argument("--log", help="variables on a log scale (default: guessed)")
    p.add_argument("--cmap", help="colormaps, e.g. sst=thermal,chl=algae (cmocean or matplotlib names)")
    p.add_argument("--path", action="append", help="track CSV (lon, lat[, time]) drawn over the cube; repeatable")
    p.add_argument("--save", help="also save the standardised cube (.nc or .zarr)")
    p.add_argument("--default", action="store_true", help="show this cube first in the viewer")

    p = sub.add_parser("demo", help="synthetic demo cube (no download)")
    p.add_argument("--id", default="demo")
    sub.add_parser("list", help="cubes of the viewer")
    p = sub.add_parser("remove", help="remove a cube from the viewer")
    p.add_argument("id")
    p = sub.add_parser("serve", help="serve the viewer on http://localhost:PORT")
    p.add_argument("--port", type=int, default=8000)

    # "--bbox -20,30,40,60": argparse would read the leading minus as an option
    argv = list(sys.argv[1:] if argv is None else argv)
    for i in range(len(argv) - 1):
        if argv[i] in ("--bbox", "--time", "--z") and argv[i + 1][:1] == "-" and argv[i + 1][1:2].isdigit():
            argv[i:i + 2] = [f"{argv[i]}={argv[i + 1]}", ""]
    a = ap.parse_args([x for x in argv if x != ""])
    if a.cmd in ("inspect", "build"):
        src = a.source[0] if len(a.source) == 1 else a.source
        table = {k: v for k, v in dict(res=a.res, time_freq=a.time_freq, z_bins=a.z_bins,
                                        values=_list(a.columns)).items() if v is not None} or None
        axes = dict(lon=a.lon_dim, lat=a.lat_dim, time=a.time_dim, z=a.z_dim)
    if a.cmd == "inspect":
        print(json.dumps(inspect(src, group=a.group, engine=a.engine, table=table, **axes), indent=1, ensure_ascii=False))
    elif a.cmd == "build":
        r = build_cube(src, a.id, title=a.title, description=a.description, variables=_list(a.variables),
                       bbox=_floats(a.bbox, 4), time=_pair(a.time), z=_floats(a.z, 2),
                       lon_dim=a.lon_dim, lat_dim=a.lat_dim, time_dim=a.time_dim, z_dim=a.z_dim, crs=a.crs,
                       group=a.group, engine=a.engine, table=table, max_cells=a.max_cells,
                       max_levels=a.max_levels, max_times=a.max_times, max_voxels=int(a.max_voxels),
                       coarsen=a.coarsen, log=_list(a.log), cmaps=_mapping(a.cmap), paths=a.path,
                       save=a.save, out=a.out, make_default=a.default)
        _report(r)
    elif a.cmd == "demo":
        _report(build_demo(a.id, out=a.out))
    elif a.cmd == "list":
        for c in list_cubes(a.out):
            print(json.dumps(c, ensure_ascii=False))
    elif a.cmd == "remove":
        print("removed" if remove_cube(a.out, a.id) else "not found", a.id)
    elif a.cmd == "serve":
        serve(a.out, a.port)
    return 0


def _report(r: dict) -> None:
    s = r["shape"]
    print(f"{r['id']}: {len(r['variables'])} variables ({', '.join(r['variables'])}), "
          f"{s['time']} times x {s['z']} levels x {s['lat']} x {s['lon']} cells -> {r['folder']} ({r['size_mb']} MB)")
    for n in r["notes"]:
        print("  note:", n)
    print(f"  view: python -m datacube serve, then http://localhost:8000/?cube={r['id']}")


def serve(cubes: Path, port: int) -> None:
    from .viewer import make_server

    with make_server(cubes, port) as httpd:
        print(f"viewer on http://localhost:{httpd.server_address[1]}/  (cubes of {cubes}; Ctrl+C to stop)")
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    sys.exit(main())
