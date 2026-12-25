"""Stream-read WHU real colored LiDAR LAS files from PortableSSD (STRICTLY READ-ONLY)
and build georeferenced WebGL .splat files + data/whu_pois_real.json.

Source files (read-only 'rb' access ONLY):
  /media/px4/PortableSSD/武大彩色点云/{1,2,3}.las  (CGCS2000 / 3-degree GK CM 114E)

Local outputs (tiny, ~30 MB total):
  public/models/whu_campus_real.splat
  public/models/whu_zone_sakura_library.splat
  public/models/whu_zone_gate_wanlin.splat
  public/models/whu_zone_admin_lingbo.splat
  public/models/scenes_catalog.json
  data/whu_pois_real.json
"""
from __future__ import annotations

import json
import math
import struct
import time
from pathlib import Path

import numpy as np

SSD_DIR = Path("/media/px4/PortableSSD/武大彩色点云")
LAS_FILES = [SSD_DIR / "1.las", SSD_DIR / "2.las", SSD_DIR / "3.las"]

ROOT = Path(__file__).resolve().parent.parent
MODELS = ROOT / "public" / "models"
DATA = ROOT / "data"

# Georeferenced coordinate origin (CGCS2000 / GK 114E -> Three.js Y-up, -Z north)
E0 = 534450.0
N0 = 3380050.0
Z0 = 20.0
WORLD_SCALE = 50.0  # 1 scene unit = 50 metres

Z_MIN, Z_MAX = 5.0, 135.0
CHUNK_POINTS = 5_000_000

SPLAT_DT = np.dtype([("pos", "<f4", 3), ("scale", "<f4", 3), ("rgba", "u1", 4), ("quat", "u1", 4)])

# Exact record dtypes for LAS 1.4 fmt 8 (38B) and LAS 1.2 fmt 3 (34B)
DT_FMT8 = np.dtype([("x", "<i4"), ("y", "<i4"), ("z", "<i4"), ("pad", "V18"), ("r", "<u2"), ("g", "<u2"), ("b", "<u2"), ("nir", "<u2")])
DT_FMT3 = np.dtype([("x", "<i4"), ("y", "<i4"), ("z", "<i4"), ("pad", "V16"), ("r", "<u2"), ("g", "<u2"), ("b", "<u2")])
assert DT_FMT8.itemsize == 38 and DT_FMT3.itemsize == 34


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
    e = 500000.0 + N * (A + (1.0 - T + C) * A**3 / 6.0 + (5.0 - 18.0 * T + T**2 + 72.0 * C - 58.0 * ep2) * A**5 / 120.0)
    n = M + N * math.tan(lat) * (A**2 / 2.0 + (5.0 - T + 9.0 * C + 4.0 * C**2) * A**4 / 24.0 + (61.0 - 58.0 * T + T**2 + 600.0 * C - 330.0 * ep2) * A**6 / 720.0)
    return e, n


def to_scene(e: float, n: float, z: float) -> list[float]:
    return [
        round((e - E0) / WORLD_SCALE, 5),
        round((z - Z0) / WORLD_SCALE, 5),
        round(-(n - N0) / WORLD_SCALE, 5),
    ]


class VoxelGrid:
    """Memory-efficient numpy-backed 3D voxel accumulator with integer key hashing."""

    def __init__(self, name: str, file_name: str, bounds: tuple[float, float, float, float],
                 voxel_m: float, splat_radius_m: float, max_points: int):
        self.name = name
        self.file_name = file_name
        self.e0, self.e1, self.n0, self.n1 = bounds
        self.voxel_m = voxel_m
        self.splat_radius_m = splat_radius_m
        self.max_points = max_points
        self.nx = int(math.ceil((self.e1 - self.e0) / voxel_m)) + 1
        self.ny = int(math.ceil((self.n1 - self.n0) / voxel_m)) + 1
        self.nz = int(math.ceil((Z_MAX - Z_MIN) / voxel_m)) + 1
        assert self.nx * self.ny * self.nz < (1 << 50)
        # Map key -> [sum_x, sum_y, sum_z, sum_r, sum_g, sum_b, count] stored via chunked dict merge
        self.keys = np.empty(0, dtype=np.int64)
        self.sums = np.empty((0, 6), dtype=np.float32)  # relative to (e0, n0, Z_MIN) + rgb
        self.cnts = np.empty(0, dtype=np.uint32)
        self._pending_keys: list[np.ndarray] = []
        self._pending_sums: list[np.ndarray] = []
        self._pending_cnts: list[np.ndarray] = []
        self._pending_len = 0

    def add_chunk(self, e: np.ndarray, n: np.ndarray, z: np.ndarray,
                  r: np.ndarray, g: np.ndarray, b: np.ndarray) -> None:
        m = (e >= self.e0) & (e <= self.e1) & (n >= self.n0) & (n <= self.n1)
        if not np.any(m):
            return
        ec, nc, zc = e[m], n[m], z[m]
        rc, gc, bc = r[m], g[m], b[m]
        ix = ((ec - self.e0) / self.voxel_m).astype(np.int64)
        iy = ((nc - self.n0) / self.voxel_m).astype(np.int64)
        iz = ((zc - Z_MIN) / self.voxel_m).astype(np.int64)
        k = (ix * self.ny + iy) * self.nz + iz

        uk, inv = np.unique(k, return_inverse=True)
        uk_n = len(uk)
        cnt = np.bincount(inv, minlength=uk_n).astype(np.uint32)
        s = np.empty((uk_n, 6), dtype=np.float32)
        s[:, 0] = np.bincount(inv, weights=ec - self.e0, minlength=uk_n)
        s[:, 1] = np.bincount(inv, weights=nc - self.n0, minlength=uk_n)
        s[:, 2] = np.bincount(inv, weights=zc - Z_MIN, minlength=uk_n)
        s[:, 3] = np.bincount(inv, weights=rc, minlength=uk_n)
        s[:, 4] = np.bincount(inv, weights=gc, minlength=uk_n)
        s[:, 5] = np.bincount(inv, weights=bc, minlength=uk_n)

        self._pending_keys.append(uk)
        self._pending_sums.append(s)
        self._pending_cnts.append(cnt)
        self._pending_len += uk_n
        if self._pending_len >= 1_500_000:
            self.consolidate()

    def consolidate(self) -> None:
        if not self._pending_keys:
            return
        all_k = np.concatenate(([self.keys] if len(self.keys) else []) + self._pending_keys)
        all_s = np.concatenate(([self.sums] if len(self.sums) else []) + self._pending_sums, axis=0)
        all_c = np.concatenate(([self.cnts] if len(self.cnts) else []) + self._pending_cnts)
        self._pending_keys.clear()
        self._pending_sums.clear()
        self._pending_cnts.clear()
        self._pending_len = 0

        uk, inv = np.unique(all_k, return_inverse=True)
        uk_n = len(uk)
        out_c = np.bincount(inv, weights=all_c, minlength=uk_n).astype(np.uint32)
        out_s = np.empty((uk_n, 6), dtype=np.float32)
        for col in range(6):
            out_s[:, col] = np.bincount(inv, weights=all_s[:, col], minlength=uk_n)
        self.keys, self.sums, self.cnts = uk, out_s, out_c

    def export_splat(self, out_path: Path) -> tuple[int, float]:
        self.consolidate()
        n = len(self.keys)
        if n == 0:
            raise RuntimeError(f"VoxelGrid {self.name} ended up empty!")
        # Rank by point count so if we cap at max_points, we keep densest real structures
        if n > self.max_points:
            # Prefer dense surfaces but keep spatial coverage via top-count + stride mix
            order = np.argsort(-self.cnts, kind="stable")
            top = order[: int(self.max_points * 0.85)]
            rest = order[int(self.max_points * 0.85) :]
            step = max(1, len(rest) // (self.max_points - len(top)))
            keep = np.concatenate([top, rest[::step][: self.max_points - len(top)]])
            sums = self.sums[keep]
            cnts = self.cnts[keep]
        else:
            sums = self.sums
            cnts = self.cnts

        m = len(cnts)
        inv_c = (1.0 / np.maximum(cnts, 1).astype(np.float32))[:, None]
        means = sums * inv_c
        e = means[:, 0] + self.e0
        no = means[:, 1] + self.n0
        z = means[:, 2] + Z_MIN
        rgb = np.clip(means[:, 3:6], 0.0, 255.0).astype(np.uint8)

        out = np.zeros(m, dtype=SPLAT_DT)
        out["pos"][:, 0] = ((e - E0) / WORLD_SCALE).astype(np.float32)
        out["pos"][:, 1] = ((z - Z0) / WORLD_SCALE).astype(np.float32)
        out["pos"][:, 2] = (-(no - N0) / WORLD_SCALE).astype(np.float32)
        rad = np.float32(self.splat_radius_m / WORLD_SCALE)
        out["scale"][:] = rad
        out["rgba"][:, :3] = rgb
        out["rgba"][:, 3] = 248
        out["quat"][:, 0] = 255
        out["quat"][:, 1:] = 128

        out.tofile(out_path)
        mb = round(out_path.stat().st_size / (1024 * 1024), 2)
        return m, mb


def main() -> None:
    t0 = time.time()
    ext_campus = json.loads((DATA / "whu_pois_extended.json").read_text(encoding="utf-8"))
    manifest = json.loads((MODELS / "manifest.json").read_text(encoding="utf-8"))
    old_catalog = json.loads((MODELS / "scenes_catalog.json").read_text(encoding="utf-8"))

    # Precompute GK114 coords for all 10 POIs
    poi_gk = []
    for p in ext_campus["pois"]:
        e, n = wgs84_to_gk114(p["lat"], p["lng"])
        poi_gk.append((p, e, n))
    poi_z_samples: dict[str, list[np.ndarray]] = {p["id"]: [] for p in ext_campus["pois"]}

    grids = [
        VoxelGrid(
            "whu_campus_real",
            "whu_campus_real.splat",
            (533680.0, 535160.0, 3379380.0, 3380760.0),
            voxel_m=1.8,
            splat_radius_m=1.40,
            max_points=280_000,
        ),
        VoxelGrid(
            "whu_zone_sakura_library",
            "whu_zone_sakura_library.splat",
            (534220.0, 534740.0, 3380000.0, 3380420.0),
            voxel_m=0.65,
            splat_radius_m=0.56,
            max_points=250_000,
        ),
        VoxelGrid(
            "whu_zone_gate_wanlin",
            "whu_zone_gate_wanlin.splat",
            (533740.0, 534460.0, 3379440.0, 3380040.0),
            voxel_m=0.80,
            splat_radius_m=0.68,
            max_points=250_000,
        ),
        VoxelGrid(
            "whu_zone_admin_lingbo",
            "whu_zone_admin_lingbo.splat",
            (534480.0, 535140.0, 3379800.0, 3380740.0),
            voxel_m=0.85,
            splat_radius_m=0.72,
            max_points=250_000,
        ),
    ]

    # Global union bbox for ultra-fast early reject
    ge0 = min(g.e0 for g in grids)
    ge1 = max(g.e1 for g in grids)
    gn0 = min(g.n0 for g in grids)
    gn1 = max(g.n1 for g in grids)

    total_scanned = 0
    total_kept = 0

    for las_path in LAS_FILES:
        ft0 = time.time()
        with las_path.open("rb") as f:  # STRICTLY READ-ONLY
            hdr = f.read(375)
            ver_maj, ver_min = hdr[24], hdr[25]
            offset_pts = struct.unpack("<I", hdr[96:100])[0]
            pt_fmt = hdr[104]
            rec_len = struct.unpack("<H", hdr[105:107])[0]
            num_pts = struct.unpack("<I", hdr[107:111])[0]
            if ver_maj == 1 and ver_min >= 4:
                num_pts = struct.unpack("<Q", hdr[247:255])[0]
            scales = struct.unpack("<3d", hdr[131:155])
            offsets = struct.unpack("<3d", hdr[155:179])
            dt = DT_FMT8 if pt_fmt == 8 and rec_len == 38 else DT_FMT3
            assert dt.itemsize == rec_len, f"Unexpected record length {rec_len} for fmt {pt_fmt}"
            f.seek(offset_pts)

            # Integer bbox thresholds for super-fast int32 pre-filter before float conversion
            ix0 = int((ge0 - offsets[0]) / scales[0])
            ix1 = int((ge1 - offsets[0]) / scales[0])
            iy0 = int((gn0 - offsets[1]) / scales[1])
            iy1 = int((gn1 - offsets[1]) / scales[1])
            iz0 = int((Z_MIN - offsets[2]) / scales[2])
            iz1 = int((Z_MAX - offsets[2]) / scales[2])

            read_pts = 0
            file_kept = 0
            while read_pts < num_pts:
                want = min(CHUNK_POINTS, num_pts - read_pts)
                arr = np.fromfile(f, dtype=dt, count=want)
                if len(arr) == 0:
                    break
                read_pts += len(arr)

                mask = (
                    (arr["x"] >= ix0) & (arr["x"] <= ix1)
                    & (arr["y"] >= iy0) & (arr["y"] <= iy1)
                    & (arr["z"] >= iz0) & (arr["z"] <= iz1)
                )
                if not np.any(mask):
                    continue
                sub = arr[mask]
                e = sub["x"].astype(np.float64) * scales[0] + offsets[0]
                n = sub["y"].astype(np.float64) * scales[1] + offsets[1]
                z = sub["z"].astype(np.float64) * scales[2] + offsets[2]
                r = (sub["r"] >> 8).astype(np.float32)
                g = (sub["g"] >> 8).astype(np.float32)
                b = (sub["b"] >> 8).astype(np.float32)
                file_kept += len(sub)

                for grid in grids:
                    grid.add_chunk(e, n, z, r, g, b)

                # Collect Z samples around each POI (30 m radius, cap per POI at 100k)
                for p, pe, pn in poi_gk:
                    pid = p["id"]
                    if sum(len(a) for a in poi_z_samples[pid]) >= 100_000:
                        continue
                    pm = (np.abs(e - pe) <= 30.0) & (np.abs(n - pn) <= 30.0)
                    if np.any(pm):
                        dist2 = (e[pm] - pe) ** 2 + (n[pm] - pn) ** 2
                        zm = z[pm][dist2 <= 900.0]
                        if len(zm):
                            poi_z_samples[pid].append(zm[:: max(1, len(zm) // 500)].astype(np.float32))

            total_scanned += read_pts
            total_kept += file_kept
            print(
                f"Scanned {las_path.name}: {read_pts:,} pts, kept in ROI={file_kept:,} "
                f"({time.time() - ft0:.1f}s)"
            )

    print(f"Total scanned: {total_scanned:,} pts, kept in ROI: {total_kept:,} pts in {time.time() - t0:.1f}s")

    # Export all 4 .splat files
    stats = {}
    for grid in grids:
        out_path = MODELS / grid.file_name
        count, mb = grid.export_splat(out_path)
        stats[grid.name] = (count, mb)
        print(f"Wrote {grid.file_name}: {count:,} pts ({mb} MB)")

    # Build data/whu_pois_real.json with 1:1 georeferenced anchors from measured roof heights
    real_pois = []
    for idx, (p, pe, pn) in enumerate(poi_gk):
        pid = p["id"]
        zs = np.concatenate(poi_z_samples[pid]) if poi_z_samples[pid] else np.array([], dtype=np.float32)
        if len(zs) >= 10:
            z_roof = float(np.quantile(zs, 0.85))
            nearby_cnt = int(len(zs))
        else:
            z_roof = float(p["elevation"])
            nearby_cnt = int(len(zs))
        scene_pos = to_scene(pe, pn, z_roof)
        real_pois.append(
            {
                **p,
                "scenePos": scene_pos,
                "orbitRadius": round(2.55 + 0.18 * (idx % 3), 3),   # 128–146 m cinematic orbit
                "orbitHeight": round(1.95 + 0.15 * (idx % 2), 3),   # 98–105 m above roof
                "lookAtOffset": [0.0, -0.08, 0.0],
                "nearbyGaussians": nearby_cnt,
                "measuredRoofElevation": round(z_roof, 2),
            }
        )
        print(
            f"  POI {pid:11s} {p['name']:12s} E={pe:.1f} N={pn:.1f} "
            f"Z_roof={z_roof:.1f}m (n={nearby_cnt}) scenePos={scene_pos}"
        )

    home_e, home_n = wgs84_to_gk114(ext_campus["home"]["lat"], ext_campus["home"]["lng"])
    real_campus = {
        **ext_campus,
        "home": {
            **ext_campus["home"],
            "pos": [-9.5, 9.2, 11.8],     # Elevated oblique panorama over WHU main campus
            "lookAt": [0.2, 0.5, -1.2],   # Facing northeast toward Sakura Hill, Library & East Lake
        },
        "pois": real_pois,
    }
    real_pois_path = DATA / "whu_pois_real.json"
    real_pois_path.write_text(json.dumps(real_campus, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Wrote {real_pois_path.name} (home E={home_e:.1f}, N={home_n:.1f})")

    # Build updated scenes_catalog.json: 4 REAL WHU scenes first + 2 NJU 3DGS reference scenes
    whu_catalog = [
        {
            "id": "whu_campus_real",
            "dataset": "whu_real",
            "isWHU": True,
            "label": "真实武大全景 · 彩色点云流畅版",
            "shortLabel": "武大实测全景",
            "description": "PortableSSD 实测武大彩色点云（1.48×1.38 km，1:1 CGCS2000 地理配准）",
            "url": "/models/whu_campus_real.splat",
            "format": "splat",
            "gaussianCount": stats["whu_campus_real"][0],
            "sizeMB": stats["whu_campus_real"][1],
            "cameraUp": [0, 1, 0],
            "initialView": {
                "pos": [-9.5, 9.2, 11.8],
                "lookAt": [0.2, 0.5, -1.2],
                "fov": 50,
            },
            "recommendedPoiIds": ["gate", "wanlin", "library", "admin", "lingbo"],
            "isDefault": True,
        },
        {
            "id": "whu_zone_sakura_library",
            "dataset": "whu_real",
            "isWHU": True,
            "label": "真实武大 · 樱顶与老图书馆精细区",
            "shortLabel": "武大·樱顶老图",
            "description": "0.65m 体素精细重建：樱花大道、老斋舍（樱花城堡）、老图书馆、理学楼",
            "url": "/models/whu_zone_sakura_library.splat",
            "format": "splat",
            "gaussianCount": stats["whu_zone_sakura_library"][0],
            "sizeMB": stats["whu_zone_sakura_library"][1],
            "cameraUp": [0, 1, 0],
            "initialView": {
                "pos": [-3.2, 5.2, 2.2],
                "lookAt": [0.4, 0.8, -3.5],
                "fov": 50,
            },
            "recommendedPoiIds": ["sakura", "laozhaishe", "library", "lixuelou"],
            "isDefault": False,
        },
        {
            "id": "whu_zone_gate_wanlin",
            "dataset": "whu_real",
            "isWHU": True,
            "label": "真实武大 · 牌坊与万林艺术区",
            "shortLabel": "武大·牌坊万林",
            "description": "0.80m 体素精细重建：武大牌坊、起降点与万林艺术博物馆",
            "url": "/models/whu_zone_gate_wanlin.splat",
            "format": "splat",
            "gaussianCount": stats["whu_zone_gate_wanlin"][0],
            "sizeMB": stats["whu_zone_gate_wanlin"][1],
            "cameraUp": [0, 1, 0],
            "initialView": {
                "pos": [-11.8, 5.6, 13.8],
                "lookAt": [-7.0, 0.4, 6.2],
                "fov": 50,
            },
            "recommendedPoiIds": ["gate", "wanlin"],
            "isDefault": False,
        },
        {
            "id": "whu_zone_admin_lingbo",
            "dataset": "whu_real",
            "isWHU": True,
            "label": "真实武大 · 行政楼与东湖凌波门区",
            "shortLabel": "武大·行政凌波",
            "description": "0.85m 体素精细重建：行政楼、宋卿体育馆、九一二操场与凌波门东湖岸线",
            "url": "/models/whu_zone_admin_lingbo.splat",
            "format": "splat",
            "gaussianCount": stats["whu_zone_admin_lingbo"][0],
            "sizeMB": stats["whu_zone_admin_lingbo"][1],
            "cameraUp": [0, 1, 0],
            "initialView": {
                "pos": [1.5, 7.2, 6.5],
                "lookAt": [6.5, 0.6, -4.5],
                "fov": 50,
            },
            "recommendedPoiIds": ["admin", "songqing", "playground", "lingbo"],
            "isDefault": False,
        },
    ]

    # Append existing NJU 3DGS reference scenes cleanly
    nju_refs = []
    for item in old_catalog:
        if item["id"] in ("campus_250k", "campus_600k"):
            nju_refs.append({
                **item,
                "dataset": "nju_demo",
                "isWHU": False,
                "isDefault": False,
                "label": f"[参考3DGS] {item['label']}",
                "shortLabel": f"南大{item['shortLabel'].replace('全景 ', '')}",
            })
    # Ensure campus_600k falls back cleanly if somehow missing
    if not any(r["id"] == "campus_600k" for r in nju_refs):
        nju_refs.append({
            "id": "campus_600k",
            "dataset": "nju_demo",
            "isWHU": False,
            "label": "[参考3DGS] 南大仙林 · 60万点标准版",
            "shortLabel": "南大60万点",
            "description": "Codex 原始交付教学替代 3DGS 模型",
            "url": manifest["url"],
            "format": manifest["format"],
            "gaussianCount": manifest["gaussianCount"],
            "sizeMB": round(manifest["sizeBytes"] / (1024 * 1024), 2),
            "cameraUp": manifest["cameraUp"],
            "initialView": manifest["initialView"],
            "recommendedPoiIds": ["gate", "library", "admin"],
            "isDefault": False,
        })

    catalog = whu_catalog + nju_refs
    (MODELS / "scenes_catalog.json").write_text(
        json.dumps(catalog, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(f"Updated scenes_catalog.json with {len(catalog)} scenes (4 real WHU + {len(nju_refs)} NJU ref)")
    print(f"ALL DONE in {time.time() - t0:.1f}s")


if __name__ == "__main__":
    main()
