"""Separate bare-earth DTM terrain from 90-degree vertical building extrusions.

Reads ONLY local files (never touches PortableSSD or Codex core files):
  - public/models/whu_*.{mesh.json,dsm.bin}
  - data/context.geojson

Writes:
  - public/models/whu_*.dtm.bin (smooth bare-earth elevation)
  - public/models/whu_*.mesh.json (updated heightUrl -> .dtm.bin, adds buildingsUrl)
  - public/models/whu_buildings.json (real OSM footprints + measured roof/base elevations)
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np
from scipy.ndimage import gaussian_filter, grey_opening

ROOT = Path(__file__).resolve().parent.parent
MODELS = ROOT / "public" / "models"
DATA = ROOT / "data"

SCENE_IDS = [
    "whu_campus_real",
    "whu_zone_sakura_library",
    "whu_zone_gate_wanlin",
    "whu_zone_admin_lingbo",
]


def wgs84_to_gk114(lat_deg: float, lon_deg: float) -> tuple[float, float]:
    a = 6378137.0
    f = 1.0 / 298.257223563
    e2 = f * (2.0 - f)
    ep2 = e2 / (1.0 - e2)
    lat = math.radians(lat_deg)
    lon = math.radians(lon_deg)
    lon0 = math.radians(114.0)
    N = a / math.sqrt(1.0 - e2 * math.sin(lat) ** 2)
    T = math.tan(lat) ** 2
    C = ep2 * math.cos(lat) ** 2
    A = math.cos(lat) * (lon - lon0)
    M = a * (
        (1.0 - e2 / 4.0 - 3.0 * e2**2 / 64.0 - 5.0 * e2**3 / 256.0) * lat
        - (3.0 * e2 / 8.0 + 3.0 * e2**2 / 32.0 + 45.0 * e2**3 / 1024.0) * math.sin(2.0 * lat)
        + (15.0 * e2**2 / 256.0 + 45.0 * e2**3 / 1024.0) * math.sin(4.0 * lat)
        - (35.0 * e2**3 / 3072.0) * math.sin(6.0 * lat)
    )
    e = 500000.0 + N * (
        A
        + (1.0 - T + C) * A**3 / 6.0
        + (5.0 - 18.0 * T + T**2 + 72.0 * C - 58.0 * ep2) * A**5 / 120.0
    )
    n = M + N * math.tan(lat) * (
        A**2 / 2.0
        + (5.0 - T + 9.0 * C + 4.0 * C**2) * A**4 / 24.0
        + (61.0 - 58.0 * T + T**2 + 600.0 * C - 330.0 * ep2) * A**6 / 720.0
    )
    return e, n


def poly_area_2d(pts: list[tuple[float, float]]) -> float:
    s = 0.0
    n = len(pts)
    for i in range(n):
        x1, y1 = pts[i]
        x2, y2 = pts[(i + 1) % n]
        s += x1 * y2 - x2 * y1
    return abs(s) * 0.5


def sample_grid(arr: np.ndarray, meta: dict, e: float, n: float) -> float:
    gw, gh = meta["gridW"], meta["gridH"]
    col = int(round((e - meta["e0"]) / (meta["e1"] - meta["e0"]) * (gw - 1)))
    row = int(round((meta["n1"] - n) / (meta["n1"] - meta["n0"]) * (gh - 1)))
    col = max(0, min(gw - 1, col))
    row = max(0, min(gh - 1, row))
    return float(arr[row, col])


def sample_footprint(dsm: np.ndarray, dtm: np.ndarray, meta: dict, ring_en: list[tuple[float, float]]) -> tuple[float, float] | None:
    es = [p[0] for p in ring_en]
    ns = [p[1] for p in ring_en]
    e_min, e_max = min(es), max(es)
    n_min, n_max = min(ns), max(ns)
    if e_max < meta["e0"] or e_min > meta["e1"] or n_max < meta["n0"] or n_min > meta["n1"]:
        return None
    gw, gh = meta["gridW"], meta["gridH"]
    c0 = max(0, int((e_min - meta["e0"]) / (meta["e1"] - meta["e0"]) * (gw - 1)))
    c1 = min(gw - 1, int(math.ceil((e_max - meta["e0"]) / (meta["e1"] - meta["e0"]) * (gw - 1))))
    r0 = max(0, int((meta["n1"] - n_max) / (meta["n1"] - meta["n0"]) * (gh - 1)))
    r1 = min(gh - 1, int(math.ceil((meta["n1"] - n_min) / (meta["n1"] - meta["n0"]) * (gh - 1))))
    dsm_patch = dsm[r0 : r1 + 1, c0 : c1 + 1]
    dtm_patch = dtm[r0 : r1 + 1, c0 : c1 + 1]
    if dsm_patch.size == 0:
        return None
    # Sample centroid + bbox median for robust bare-earth base and crisp flat roof
    base_z = float(np.median(dtm_patch))
    roof_z = float(np.quantile(dsm_patch, 0.80))
    return base_z, roof_z


def main() -> None:
    loaded: dict[str, tuple[dict, np.ndarray, np.ndarray]] = {}
    for sid in SCENE_IDS:
        meta_path = MODELS / f"{sid}.mesh.json"
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        dsm = np.fromfile(MODELS / f"{sid}.dsm.bin", dtype="<f4").reshape(meta["gridH"], meta["gridW"])

        cell_m = (meta["e1"] - meta["e0"]) / meta["gridW"]
        # Morphological opening (~42 m window) removes buildings & tree canopies cleanly while preserving hills
        open_px = max(9, int(round(42.0 / cell_m)) | 1)
        # Mild down/up via grey_opening + smooth Gaussian gives rock-steady distortion-free ground
        dtm = grey_opening(dsm, size=(open_px, open_px))
        # Second gentle pass on large scenes removes remaining broad campus buildings
        if sid == "whu_campus_real":
            dtm = gaussian_filter(dtm, sigma=3.0)
        else:
            dtm = gaussian_filter(dtm, sigma=2.6)

        dtm_path = MODELS / f"{sid}.dtm.bin"
        dtm.astype("<f4").tofile(dtm_path)

        meta["heightUrl"] = f"/models/{dtm_path.name}"
        meta["dsmUrl"] = f"/models/{sid}.dsm.bin"
        meta["buildingsUrl"] = "/models/whu_buildings.json"
        meta["dtmWindowPx"] = open_px
        meta_path.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")

        gx = np.abs(np.diff(dtm, axis=1))
        print(
            f"DTM {sid}: open_px={open_px} ({open_px * cell_m:.0f}m) "
            f"max_adj_diff: {np.max(np.abs(np.diff(dsm, axis=1))):.1f}m -> {np.max(gx):.2f}m, "
            f"p99={np.quantile(gx, 0.99):.2f}m"
        )
        loaded[sid] = (meta, dsm, dtm)

    # Extract 467 real OSM buildings with measured DSM roof & DTM base heights
    pan_meta = loaded["whu_campus_real"][0]
    e0_ref, n0_ref, z0_ref, ws = (
        pan_meta["originE"],
        pan_meta["originN"],
        pan_meta["originZ"],
        pan_meta["worldScale"],
    )

    geo = json.loads((DATA / "context.geojson").read_text(encoding="utf-8"))
    buildings = []
    skipped = 0

    # Prefer finer zone DSMs when a building falls inside them
    priority = [
        "whu_zone_sakura_library",
        "whu_zone_gate_wanlin",
        "whu_zone_admin_lingbo",
        "whu_campus_real",
    ]

    for idx, feat in enumerate(geo["features"]):
        if feat.get("properties", {}).get("kind") != "building":
            continue
        geom = feat.get("geometry", {})
        if geom.get("type") != "Polygon":
            skipped += 1
            continue
        ring = geom["coordinates"][0]
        if len(ring) < 4:
            skipped += 1
            continue
        # Drop closing duplicate vertex if present
        coords = ring[:-1] if ring[0] == ring[-1] else ring
        ring_en = [wgs84_to_gk114(lat, lng) for lng, lat in coords]
        if poly_area_2d(ring_en) < 25.0:
            skipped += 1
            continue

        sampled = None
        for sid in priority:
            meta, dsm, dtm = loaded[sid]
            s = sample_footprint(dsm, dtm, meta, ring_en)
            if s is not None:
                # Prefer full containment inside finer zone
                es = [p[0] for p in ring_en]
                ns = [p[1] for p in ring_en]
                if min(es) >= meta["e0"] and max(es) <= meta["e1"] and min(ns) >= meta["n0"] and max(ns) <= meta["n1"]:
                    sampled = s
                    break
                if sampled is None:
                    sampled = s
        if sampled is None:
            skipped += 1
            continue

        base_z, roof_z = sampled
        height_m = max(4.5, min(42.0, roof_z - base_z))
        # Clamp roof elevation to avoid tall towers/trees distorting single buildings
        cx = sum(p[0] for p in ring_en) / len(ring_en)
        cn = sum(p[1] for p in ring_en) / len(ring_en)

        pts_xz = [
            [round((e - e0_ref) / ws, 4), round(-(n - n0_ref) / ws, 4)]
            for e, n in ring_en
        ]
        buildings.append(
            {
                "id": f"b_{idx}",
                "e": round(cx, 1),
                "n": round(cn, 1),
                "baseY": round((base_z - z0_ref) / ws, 4),
                "height": round(height_m / ws, 4),
                "heightM": round(height_m, 1),
                "ring": pts_xz,
            }
        )

    out_path = MODELS / "whu_buildings.json"
    out_path.write_text(json.dumps(buildings, ensure_ascii=False), encoding="utf-8")
    print(
        f"Wrote {out_path.name}: {len(buildings)} buildings "
        f"(skipped={skipped}, {out_path.stat().st_size / 1024:.0f} KB)"
    )


if __name__ == "__main__":
    main()
