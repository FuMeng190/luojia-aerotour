"""Generate a 250k-point smooth LOD model, 3 high-density sub-zones, and an extended 10-POI dataset.

Reads Codex's existing outputs read-only:
  - public/models/scene.splat
  - public/models/manifest.json
  - data/whu_pois.json
Writes ONLY new additive files:
  - public/models/scene_250k.splat
  - public/models/zone_east_pavilion.splat
  - public/models/zone_west_courtyard.splat
  - public/models/zone_south_plaza.splat
  - public/models/scenes_catalog.json
  - data/whu_pois_extended.json
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np
from scipy.ndimage import gaussian_filter

ROOT = Path(__file__).resolve().parent.parent
MODELS = ROOT / "public" / "models"
DATA = ROOT / "data"
DT = np.dtype([("pos", "<f4", 3), ("scale", "<f4", 3), ("rgba", "u1", 4), ("quat", "u1", 4)])

FAST_COUNT = 250_000
ZONE_CAP = 240_000

NEW_POIS = [
    {
        "id": "laozhaishe",
        "name": "老斋舍（樱花城堡）",
        "lat": 30.54155,
        "lng": 114.35865,
        "elevation": 62.4,
        "themes": ["樱花经典线", "民国建筑线"],
        "narration": "紧邻樱花大道的老斋舍是武汉大学最具标志性的早期学生宿舍群。沿山势叠建的四栋楼体以拱门相连，屋顶绿瓦与花海交错，俯瞰宛如一座依山而筑的校园城堡。",
    },
    {
        "id": "lixuelou",
        "name": "理学楼",
        "lat": 30.54032,
        "lng": 114.35962,
        "elevation": 65.0,
        "themes": ["民国建筑线"],
        "narration": "理学楼坐落于狮子山腰，与工学院、文学院遥相呼应。庄重的石质立面与对称中轴体现出民国时期校园规划的严谨秩序，透过树冠缝隙还能望见屋脊线条。",
    },
    {
        "id": "songqing",
        "name": "宋卿体育馆",
        "lat": 30.53875,
        "lng": 114.36135,
        "elevation": 54.8,
        "themes": ["民国建筑线"],
        "narration": "九一二操场东侧的宋卿体育馆以大跨度拱形屋面闻名，是民国校园建筑中兼具力学美感与文化记忆的代表作。低空斜视角下，山墙轮廓与周围林荫层次分明。",
    },
    {
        "id": "playground",
        "name": "九一二操场",
        "lat": 30.54052,
        "lng": 114.36125,
        "elevation": 58.0,
        "themes": ["樱花经典线"],
        "narration": "九一二操场被樱顶、行政楼与体育馆环抱，是武大最开阔的中央活动空间。从高空环视一圈，可以同时将四周红墙绿瓦的历史建筑群尽收眼底。",
    },
]


def to_local_xz(lng: float, lat: float, origin_lng: float, origin_lat: float) -> tuple[float, float]:
    """WGS84 local tangent plane approximation in metres matching src/core/geometry.ts."""
    rad = math.pi / 180.0
    a = 6378137.0
    f = 1 / 298.257223563
    e2 = f * (2 - f)
    sin_lat = math.sin(origin_lat * rad)
    denom = math.sqrt(1 - e2 * sin_lat * sin_lat)
    rn = a / denom
    rm = a * (1 - e2) / (denom**3)
    east = (lng - origin_lng) * rad * rn * math.cos(origin_lat * rad)
    south = -(lat - origin_lat) * rad * rm
    return east, south


def point_to_seg_dist(px: float, pz: float, ax: float, az: float, bx: float, bz: float) -> float:
    dx, dz = bx - ax, bz - az
    len2 = dx * dx + dz * dz
    if len2 < 1e-12:
        return math.hypot(px - ax, pz - az)
    t = max(0.0, min(1.0, ((px - ax) * dx + (pz - az) * dz) / len2))
    return math.hypot(px - (ax + t * dx), pz - (az + t * dz))


def point_in_poly(px: float, pz: float, poly: list[tuple[float, float]]) -> bool:
    inside = False
    j = len(poly) - 1
    for i in range(len(poly)):
        xi, zi = poly[i]
        xj, zj = poly[j]
        if ((zi > pz) != (zj > pz)) and (px < (xj - xi) * (pz - zi) / (zj - zi + 1e-15) + xi):
            inside = not inside
        j = i
    return inside


def check_no_zone_conflict(poi: dict, campus: dict) -> float:
    ox, oy = campus["home"]["lng"], campus["home"]["lat"]
    px, pz = to_local_xz(poi["lng"], poi["lat"], ox, oy)
    min_clearance = float("inf")
    for z in campus["noFlyZones"]:
        if z["kind"] == "HEIGHT_LIMIT" and campus["flightAltitudeM"] <= z["maxAltitudeM"]:
            continue
        poly = [to_local_xz(lng, lat, ox, oy) for lng, lat in z["polygon"]]
        if point_in_poly(px, pz, poly):
            raise ValueError(f"POI {poi['id']} ({poi['name']}) lies inside restricted zone {z['id']}")
        for i in range(len(poly)):
            a, b = poly[i], poly[(i + 1) % len(poly)]
            min_clearance = min(min_clearance, point_to_seg_dist(px, pz, a[0], a[1], b[0], b[1]))
    required = campus["physicalOrbitRadiusM"] + 5.0
    if min_clearance <= required:
        raise ValueError(
            f"POI {poi['id']} clearance {min_clearance:.1f}m <= required {required:.1f}m"
        )
    return min_clearance


def pick_new_anchors(splats: np.ndarray, existing: list[dict], new_count: int) -> list[dict]:
    p = splats["pos"].astype(float)
    x, y, z = p.T
    r, g, b, a = splats["rgba"].astype(float).T
    xmin, _, zmin = p.min(axis=0)
    xmax, _, zmax = p.max(axis=0)
    edges = [np.linspace(xmin, xmax, 181), np.linspace(zmin, zmax, 181)]
    cx, cz = [(axis[:-1] + axis[1:]) / 2 for axis in edges]
    xx, zz = np.meshgrid(cx, cz, indexing="ij")

    # Prefer well-supported, elevated surfaces (roofs/terraces/courtyards) inside safe margins.
    surface = (y > np.quantile(y, 0.50)) & (a > 90)
    bright_roof = surface & (r + b > 2 * g - 35) & (r + g + b > 200)

    def density(w, sigma):
        return gaussian_filter(np.histogram2d(x, z, bins=edges, weights=w)[0], sigma, mode="constant")

    support = density(a / 255.0, 9)
    footprint = np.histogram2d(x, z, bins=edges, weights=(a > 64).astype(float))[0]
    occupancy = gaussian_filter((footprint >= 1).astype(float), 10, mode="constant")
    score = np.sqrt(density(bright_roof.astype(float), 4) * support) * occupancy**5
    score[occupancy < 0.72] = 0
    score[(np.minimum(xx - xmin, xmax - xx) < 2.2) | (np.minimum(zz - zmin, zmax - zz) < 2.2)] = 0
    score[support < 0.20 * support.max()] = 0

    # Suppress around existing anchors so all 10 POIs are nicely distributed
    for ex in existing:
        ex_x, _, ex_z = ex["scenePos"]
        sep = np.hypot(xx - ex_x, zz - ex_z)
        score *= np.clip((sep - 2.35) / 1.8, 0.0, 1.0)

    items = []
    for idx in range(new_count):
        i = np.unravel_index(score.argmax(), score.shape)
        if score[i] <= 0:
            raise ValueError(f"Insufficient supported anchor candidate at index {idx}")
        dist = np.hypot(x - xx[i], z - zz[i])
        local = (dist < 0.72) & surface
        level = np.quantile(y[local], 0.65)
        nearest = np.argmin(np.where(local, dist**2 + (y - level) ** 2, np.inf))
        pt = p[nearest]
        radius = round(1.82 + 0.09 * (idx % 3), 3)
        height = round(max(2.05, float(np.quantile(y[dist < 2.2], 0.995) - pt[1]) + 0.50), 4)
        items.append(
            {
                "scenePos": [float(v) for v in pt],
                "orbitRadius": radius,
                "orbitHeight": height,
                "lookAtOffset": [0, -0.06, 0],
                "nearbyGaussians": int((dist < 0.8).sum()),
            }
        )
        sep = np.hypot(xx - pt[0], zz - pt[2])
        score *= np.clip((sep - 2.35) / 1.8, 0.0, 1.0)
    return items


def write_splat(path: Path, arr: np.ndarray) -> float:
    arr.tofile(path)
    return round(path.stat().st_size / (1024 * 1024), 2)


def nearest_pois(anchors: list[dict], predicate, k: int = 4) -> list[str]:
    matched = [a["id"] for a in anchors if predicate(a["scenePos"])]
    return matched[: max(2, k)] if len(matched) >= 2 else [a["id"] for a in anchors[:3]]


def main() -> None:
    splats = np.fromfile(MODELS / "scene.splat", dtype=DT)
    manifest = json.loads((MODELS / "manifest.json").read_text(encoding="utf-8"))
    campus = json.loads((DATA / "whu_pois.json").read_text(encoding="utf-8"))
    print(f"Loaded scene.splat: {len(splats):,} splats")

    # 1. Fast 250k LOD (scene.splat is already importance-sorted descending)
    fast = splats[:FAST_COUNT]
    fast_mb = write_splat(MODELS / "scene_250k.splat", fast)
    print(f"Wrote scene_250k.splat: {len(fast):,} splats ({fast_mb} MB)")

    # 2. Three high-density sub-zones (<= 240k splats each, original coordinate frame untouched)
    pos = splats["pos"]
    x, _, z = pos[:, 0], pos[:, 1], pos[:, 2]

    zone_defs = [
        {
            "id": "zone_east",
            "file": "zone_east_pavilion.splat",
            "label": "东区 · 湖畔现代馆区",
            "shortLabel": "东区馆区",
            "description": "保留高密度斜屋面现代场馆、运河水面与桥梁（x ≥ -1.5）",
            "mask": x >= -1.5,
            "initialView": {
                "pos": [4.2, 5.2, 4.4],
                "lookAt": [2.8, 0.9, -1.2],
                "fov": 50,
            },
            "poiFilter": lambda p: p[0] >= 0.0,
        },
        {
            "id": "zone_west",
            "file": "zone_west_courtyard.splat",
            "label": "西区 · 林荫庭院建筑群",
            "shortLabel": "西区庭院",
            "description": "聚焦西侧教学楼庭院、林荫大道与北侧楼群（x ≤ 1.5, z ≤ 2.5）",
            "mask": (x <= 1.5) & (z <= 2.5),
            "initialView": {
                "pos": [-2.8, 5.6, 2.2],
                "lookAt": [-3.0, 0.9, -2.8],
                "fov": 50,
            },
            "poiFilter": lambda p: p[0] <= 0.5 and p[2] <= 2.0,
        },
        {
            "id": "zone_south",
            "file": "zone_south_plaza.splat",
            "label": "南区 · 综合楼与广场片区",
            "shortLabel": "南区广场",
            "description": "聚焦南侧综合建筑、行道树林与开阔广场（z ≥ -1.5）",
            "mask": z >= -1.5,
            "initialView": {
                "pos": [1.8, 5.4, 7.2],
                "lookAt": [-1.2, 0.9, 2.6],
                "fov": 50,
            },
            "poiFilter": lambda p: p[2] >= -0.5,
        },
    ]

    # 3. Pick 4 new anchors and build whu_pois_extended.json (10 POIs total)
    new_anchors = pick_new_anchors(splats, campus["pois"], len(NEW_POIS))
    extended_pois = list(campus["pois"])
    for meta, anchor in zip(NEW_POIS, new_anchors):
        poi = {
            **meta,
            **anchor,
            "narrationSeconds": round(len(meta["narration"]) / 4.0, 1),
        }
        clearance = check_no_zone_conflict(poi, campus)
        print(
            f"  Added POI {poi['id']:11s} {poi['name']} clearance={clearance:.1f}m "
            f"scenePos={[round(v, 2) for v in poi['scenePos']]} nearby={poi['nearbyGaussians']}"
        )
        extended_pois.append(poi)

    # Order all 10 POIs roughly south-west -> south-east -> center -> north -> east lake
    fixed_order_10 = [
        "gate",
        "wanlin",
        "songqing",
        "admin",
        "playground",
        "lixuelou",
        "laozhaishe",
        "sakura",
        "library",
        "lingbo",
    ]
    assert set(fixed_order_10) == {p["id"] for p in extended_pois}

    extended_campus = {
        **campus,
        "pois": extended_pois,
        "fixedOrder": fixed_order_10,
    }
    ext_path = DATA / "whu_pois_extended.json"
    ext_path.write_text(json.dumps(extended_campus, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Wrote {ext_path.name} with {len(extended_pois)} POIs")

    # 4. Write sub-zone splats and scenes_catalog.json
    catalog = [
        {
            "id": "campus_250k",
            "label": "全景校园 · 25万点极速版",
            "shortLabel": "全景 25万点",
            "description": "按重要性保留前 250,000 个高斯点，兼顾全景覆盖与极速巡航帧率",
            "url": "/models/scene_250k.splat",
            "format": "splat",
            "gaussianCount": len(fast),
            "sizeMB": fast_mb,
            "cameraUp": manifest["cameraUp"],
            "initialView": manifest["initialView"],
            "recommendedPoiIds": ["gate", "library", "admin"],
            "isDefault": True,
        },
        {
            "id": "campus_600k",
            "label": "全景校园 · 60万点标准版",
            "shortLabel": "全景 60万点",
            "description": "Codex 原始交付完整模型（600,000 点），细节更完整，适合高配独显静览",
            "url": manifest["url"],
            "format": manifest["format"],
            "gaussianCount": manifest["gaussianCount"],
            "sizeMB": round(manifest["sizeBytes"] / (1024 * 1024), 2),
            "cameraUp": manifest["cameraUp"],
            "initialView": manifest["initialView"],
            "recommendedPoiIds": ["gate", "laozhaishe", "library", "admin"],
            "isDefault": False,
        },
    ]

    for zd in zone_defs:
        subset = splats[zd["mask"]][:ZONE_CAP]
        mb = write_splat(MODELS / zd["file"], subset)
        rec = nearest_pois(extended_pois, zd["poiFilter"], k=4)
        print(f"Wrote {zd['file']}: {len(subset):,} splats ({mb} MB) rec={rec}")
        catalog.append(
            {
                "id": zd["id"],
                "label": zd["label"],
                "shortLabel": zd["shortLabel"],
                "description": zd["description"],
                "url": f"/models/{zd['file']}",
                "format": "splat",
                "gaussianCount": int(len(subset)),
                "sizeMB": mb,
                "cameraUp": manifest["cameraUp"],
                "initialView": zd["initialView"],
                "recommendedPoiIds": rec,
                "isDefault": False,
            }
        )

    cat_path = MODELS / "scenes_catalog.json"
    cat_path.write_text(json.dumps(catalog, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Wrote {cat_path.name} with {len(catalog)} scenes")


if __name__ == "__main__":
    main()
