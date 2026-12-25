"""Campus geography. All arrays are south-to-north, in metres relative to the configured EN origin."""

from pathlib import Path
import json
import xml.etree.ElementTree as ET
import numpy as np
import cv2
from scipy import ndimage as nd
from scipy.interpolate import LinearNDInterpolator
from shapely.geometry import Polygon, LineString, box
from shapely.geometry.polygon import orient
from build_whu_dtm_buildings import wgs84_to_gk114

ROOT = Path(__file__).resolve().parents[1]
DATA, MOD = ROOT / "data", ROOT / "public/models"
ORIGIN = np.array([534450.0, 3380050.0])
AREA = box(-700, -580, 730, 630)
SHAPE = (1210, 1430)
ORG = np.array([700, 580])
POIS = json.loads((DATA / "whu_pois_real.json").read_text())["pois"]
MODEL = "whu_campus_blender_full"


def en(p):
    x, y, z = p["scenePos"]
    return np.array([x * 50, -z * 50, y * 50 + 20])


def rings(p):
    return [np.asarray(r.coords)[:-1] for r in (p.exterior, *p.interiors)]


def rasterize(poly):
    mask = np.zeros(SHAPE, np.uint8)
    cv2.fillPoly(
        mask, [np.round((ring + ORG - 0.5) * 16).astype("i4") for ring in rings(poly)], 1, shift=4
    )
    return mask.astype(bool)


def at(field, xy, order=1):
    uv = np.asarray(xy) + ORG - 0.5
    return nd.map_coordinates(field, uv[:, ::-1].T, order=order, mode="nearest")


def load_map():
    ways = json.loads((DATA / "whu_blender_osm.json").read_text())["ways"]
    xy = {}

    def project(coords):
        return np.array([wgs84_to_gk114(lat, lng) for lng, lat in coords]) - ORIGIN

    for feat in json.loads((DATA / "context.geojson").read_text())["features"]:
        if feat["properties"]["kind"] == "building":
            key = str(feat["id"])
            xy[key] = project(feat["geometry"]["coordinates"][0])
            ways.setdefault(key, {"building": "yes"})
    for tile in ("nw", "south"):
        tree = ET.parse(DATA / f"whu_osm_{tile}.xml")
        nodes = {n.get("id"): (float(n.get("lon")), float(n.get("lat"))) for n in tree.findall("node")}
        for w in tree.findall("way"):
            key = w.get("id")
            tags = {t.get("k"): t.get("v") for t in w.findall("tag")}
            if "building" in tags:
                ways.setdefault(key, tags)
                xy[key] = project([nodes[n.get("ref")] for n in w.findall("nd")])
    buildings, extras = {}, {}
    for k, t in ways.items():
        pts = xy.get(k, t.get("localEN"))
        if pts is None or len(pts) < 2:
            continue
        if "building" not in t:
            extras[k] = (LineString(pts) if k.startswith("14858") else Polygon(pts)).intersection(AREA)
            continue
        if (
            len(pts) < 3
            or t["building"] in ["grandstand", "no"]
            or t.get("layer") == "-1"
            and k != "1444076093"
        ):
            continue
        geom = Polygon(pts, t.get("holes", [])).buffer(0).intersection(AREA)
        if geom.geom_type != "Polygon" or geom.area < 16:
            continue
        if k in (
            "1444076090",
            "1444076091",
            "1444076092",
            "1444076094",
            "1444076095",
            "1444076128",
            "1444076129",
        ):
            continue
        geom = orient(geom.simplify(0.36, preserve_topology=True), 1.0)
        buildings[k] = dict(poly=geom, tags=t)
    return buildings, extras


def fill(arr):
    bad = ~np.isfinite(arr)
    out = arr.copy()
    coords = nd.distance_transform_edt(bad, return_indices=True, return_distances=False)
    out[bad] = out[tuple(coords[:, bad])]
    return out


def prepare(path):
    info = json.loads((MOD / "whu_core_ortho.json").read_text())
    assert [info[k] for k in ("e0", "e1", "n0", "n1", "originE", "originN", "worldScale")] == [
        533750,
        535180,
        3379470,
        3380680,
        534450,
        3380050,
        50,
    ]
    raw = np.load(path)
    lo, med, hi, top = raw["grids"]
    print("LAS coverage", np.isfinite(med).mean(), flush=True)
    buildings, extra = load_map()
    solid = np.zeros(SHAPE, bool)
    for b in buildings.values():
        solid |= rasterize(b["poly"])
    # Filter sparse low returns and bridge over roofs using low ground candidates.
    valid = np.isfinite(lo) & (med >= 7) & (med < 125)
    low = nd.median_filter(fill(np.where(valid & (lo > 6), lo, np.nan)), size=3)
    high = nd.median_filter(fill(np.where(valid, top, np.nan)), size=3)
    ground = nd.grey_opening(low, size=(27, 27))
    land = (low - ground < 1.85) & valid & ~nd.maximum_filter(solid, size=5)
    ground2 = nd.gaussian_filter(nd.grey_opening(low, size=(49, 49)), 3)
    land &= (low - ground2 < 5.5) | (low > 65)
    # Lock well-observed foothills, keep roofs and canopy out of the interpolation.
    yy, xx = np.mgrid[0:1210, 0:1430]
    reliable = land & (xx % 3 == 0) & (yy % 3 == 0)
    f = LinearNDInterpolator(np.column_stack([yy[reliable], xx[reliable]]), low[reliable])
    grids = f(yy[::2, ::2], xx[::2, ::2])
    dtm = nd.gaussian_filter(
        cv2.resize(fill(grids).astype("f"), (1430, 1210), interpolation=cv2.INTER_LINEAR), 3
    )
    # The athletic field is one level, even at the edge adjoining the stands.
    court = rasterize(extra["1382740445"])
    floor = np.nanmedian(med[court])
    weight = nd.gaussian_filter(court.astype("f"), 3)
    dtm = dtm * (1 - weight) + floor * weight
    # Historic terrace behind the dormitories. Constrain to the adjacent plaza elevation.
    terrace = Polygon([(-132, 212), (-52, 230), (-30, 265), (-103, 280), (-143, 262)])
    w = nd.gaussian_filter(rasterize(terrace).astype("f"), 5)
    dtm = dtm * (1 - w) + 55.0 * w
    lake = extra["1289033500"]
    water = rasterize(lake)
    # LAS returns are absent over open water. The shoreline footway sets the water datum.
    waterfront = extra["1485837539"]
    samples = np.array(
        [waterfront.interpolate(t, normalized=True).coords[0] for t in np.linspace(0.2, 1, 140)]
    )
    water_z = float(np.percentile(at(dtm, samples), 25) - 1.2)
    shore = nd.gaussian_filter(nd.maximum_filter(water, size=7).astype("f"), 1.8)
    dtm = dtm * (1 - shore) + (water_z - 1.1) * shore
    for k, b in buildings.items():
        mask = rasterize(b["poly"])
        rim = nd.maximum_filter(mask, size=7) & ~mask
        walls = dtm[rim]
        footprint = hi[mask & np.isfinite(hi)]
        base = float(np.percentile(walls, 10))
        top_z = float(np.quantile(footprint, 0.66)) if len(footprint) else base + 9.0
        if top_z < base + 3.8:
            levels = b["tags"].get("building:levels", "3")
            top_z = base + 3.25 * (int(levels) if levels.isdigit() else 3)
        b.update(
            base=base,
            low=float(walls.min() - 1.0),
            roof=min(float(top_z), base + 78),
            observations=len(footprint),
        )
    print(len(buildings), "footprints, lake elevation", water_z, "field", floor, flush=True)
    return dict(
        buildings=buildings,
        extras=extra,
        dtm=dtm,
        high=high,
        lo=low,
        water=water,
        water_z=water_z,
        solid=solid,
        court=court,
        raw_coverage=float(np.isfinite(med).mean()),
        coverage=float(valid.mean()),
        las=json.loads(str(raw["stats"])),
        floor=float(floor),
        valid=valid,
    )
