"""Stream-read WHU real colored LiDAR LAS files from PortableSSD (STRICTLY READ-ONLY)
and build photorealistic 2.5D Textured DSM Meshes (continuous heightfield + sharp orthophoto).

Source files (read-only 'rb' ONLY):
  /media/px4/PortableSSD/武大彩色点云/{1,2,3}.las

Outputs (~8-12 MB total in public/models/):
  whu_campus_real.{mesh.json,dsm.bin,jpg}
  whu_zone_sakura_library.{mesh.json,dsm.bin,jpg}
  whu_zone_gate_wanlin.{mesh.json,dsm.bin,jpg}
  whu_zone_admin_lingbo.{mesh.json,dsm.bin,jpg}
  scenes_catalog.json (updated)
"""
from __future__ import annotations

import json
import struct
import time
from pathlib import Path

import numpy as np
from PIL import Image, ImageEnhance, ImageFilter
from scipy.ndimage import distance_transform_edt, gaussian_filter, median_filter

SSD_DIR = Path("/media/px4/PortableSSD/武大彩色点云")
LAS_FILES = [SSD_DIR / "1.las", SSD_DIR / "2.las", SSD_DIR / "3.las"]

ROOT = Path(__file__).resolve().parent.parent
MODELS = ROOT / "public" / "models"

E0 = 534450.0
N0 = 3380050.0
Z0 = 20.0
WORLD_SCALE = 50.0

Z_MIN, Z_MAX = 5.0, 120.0
CHUNK_POINTS = 6_000_000
STRIDE = 2  # ~500M real points sampled -> ultra-dense orthophoto coverage

DT_FMT8 = np.dtype([("x", "<i4"), ("y", "<i4"), ("z", "<i4"), ("pad", "V18"), ("r", "<u2"), ("g", "<u2"), ("b", "<u2"), ("nir", "<u2")])
DT_FMT3 = np.dtype([("x", "<i4"), ("y", "<i4"), ("z", "<i4"), ("pad", "V16"), ("r", "<u2"), ("g", "<u2"), ("b", "<u2")])


class DSMBuilder:
    def __init__(
        self,
        id_: str,
        label: str,
        short_label: str,
        description: str,
        bounds: tuple[float, float, float, float],
        tex_w: int,
        tex_h: int,
        grid_w: int,
        grid_h: int,
        initial_view: dict,
        recommended_pois: list[str],
        is_default: bool = False,
    ):
        self.id = id_
        self.label = label
        self.short_label = short_label
        self.description = description
        self.e0, self.e1, self.n0, self.n1 = bounds
        self.tex_w = tex_w
        self.tex_h = tex_h
        self.grid_w = grid_w
        self.grid_h = grid_h
        self.initial_view = initial_view
        self.recommended_pois = recommended_pois
        self.is_default = is_default

        # Row 0 = North (n1), Row tex_h-1 = South (n0); Col 0 = West (e0), Col tex_w-1 = East (e1)
        self.z_max = np.full((tex_h, tex_w), -1e9, dtype=np.float32)
        self.rgb = np.zeros((tex_h, tex_w, 3), dtype=np.uint8)
        self.filled = np.zeros((tex_h, tex_w), dtype=bool)
        # Also track running top-band color average so pixels aren't noisy single returns
        self.z_acc = np.zeros((tex_h, tex_w), dtype=np.float32)
        self.z_cnt = np.zeros((tex_h, tex_w), dtype=np.uint16)

    def add_chunk(
        self,
        e: np.ndarray,
        n: np.ndarray,
        z: np.ndarray,
        r: np.ndarray,
        g: np.ndarray,
        b: np.ndarray,
    ) -> None:
        m = (e >= self.e0) & (e <= self.e1) & (n >= self.n0) & (n <= self.n1)
        if not np.any(m):
            return
        ec, nc, zc = e[m], n[m], z[m]
        rc, gc, bc = r[m], g[m], b[m]
        col = np.clip(((ec - self.e0) / (self.e1 - self.e0) * (self.tex_w - 1)).astype(np.int32), 0, self.tex_w - 1)
        row = np.clip(((self.n1 - nc) / (self.n1 - self.n0) * (self.tex_h - 1)).astype(np.int32), 0, self.tex_h - 1)
        flat = row * self.tex_w + col

        # Sort ascending by Z so highest visible surface (roof / canopy / road) wins cleanly
        order = np.argsort(zc, kind="quicksort")
        flat_s = flat[order]
        z_s = zc[order].astype(np.float32)
        r_s = rc[order]
        g_s = gc[order]
        b_s = bc[order]

        z_flat = self.z_max.ravel()
        upd = z_s >= z_flat[flat_s]
        if np.any(upd):
            fi = flat_s[upd]
            zs = z_s[upd]
            z_flat[fi] = zs
            self.filled.ravel()[fi] = True
            rgb_flat = self.rgb.reshape(-1, 3)
            rgb_flat[fi, 0] = r_s[upd]
            rgb_flat[fi, 1] = g_s[upd]
            rgb_flat[fi, 2] = b_s[upd]

    def export(self) -> dict:
        t0 = time.time()
        fill_ratio = float(self.filled.mean())
        print(f"  Exporting {self.id}: raw fill={fill_ratio * 100:.1f}%")

        # Seamless EDT nearest-neighbor hole fill for both texture & elevation
        mask = self.filled
        if not np.all(mask):
            idx = distance_transform_edt(~mask, return_distances=False, return_indices=True)
            rgb_filled = self.rgb[idx[0], idx[1]]
            z_filled = self.z_max[idx[0], idx[1]]
        else:
            rgb_filled = self.rgb
            z_filled = self.z_max

        # Smooth tiny LiDAR spikes while preserving crisp building footprints & hills
        z_clean = z_filled.copy()
        p01, p99 = np.quantile(z_clean, [0.002, 0.998])
        z_clean = np.clip(z_clean, p01, p99)

        # Downsample heightfield cleanly to (grid_h, grid_w) using block max/mean mix
        bh = self.tex_h / self.grid_h
        bw = self.tex_w / self.grid_w
        # Use PIL bilinear resize for ultra-clean heightfield, then light median+gaussian
        z_img = Image.fromarray(z_clean, mode="F").resize((self.grid_w, self.grid_h), resample=Image.BILINEAR)
        z_grid = np.asarray(z_img, dtype=np.float32)
        z_grid = median_filter(z_grid, size=3)
        z_grid = gaussian_filter(z_grid, sigma=0.75)

        dsm_path = MODELS / f"{self.id}.dsm.bin"
        z_grid.astype("<f4").tofile(dsm_path)

        # Photographic polish on orthophoto texture (subtle natural color + gentle unsharp mask)
        tex_img = Image.fromarray(rgb_filled, mode="RGB")
        tex_img = ImageEnhance.Contrast(tex_img).enhance(1.06)
        tex_img = ImageEnhance.Color(tex_img).enhance(1.08)
        tex_img = ImageEnhance.Brightness(tex_img).enhance(1.04)
        tex_img = tex_img.filter(ImageFilter.UnsharpMask(radius=1.1, percent=105, threshold=2))

        tex_path = MODELS / f"{self.id}.jpg"
        tex_img.save(tex_path, format="JPEG", quality=91, optimize=True, progressive=True)

        meta = {
            "id": self.id,
            "e0": self.e0,
            "e1": self.e1,
            "n0": self.n0,
            "n1": self.n1,
            "originE": E0,
            "originN": N0,
            "originZ": Z0,
            "worldScale": WORLD_SCALE,
            "gridW": self.grid_w,
            "gridH": self.grid_h,
            "texW": self.tex_w,
            "texH": self.tex_h,
            "heightUrl": f"/models/{dsm_path.name}",
            "textureUrl": f"/models/{tex_path.name}",
            "fillRatio": round(fill_ratio, 4),
            "zMinM": round(float(z_grid.min()), 2),
            "zMaxM": round(float(z_grid.max()), 2),
        }
        meta_path = MODELS / f"{self.id}.mesh.json"
        meta_path.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")

        total_mb = round((dsm_path.stat().st_size + tex_path.stat().st_size) / (1024 * 1024), 2)
        print(
            f"  Wrote {self.id}: tex={tex_path.stat().st_size / 1024:.0f}KB "
            f"dsm={dsm_path.stat().st_size / 1024:.0f}KB total={total_mb}MB "
            f"Z=[{meta['zMinM']}, {meta['zMaxM']}] ({time.time() - t0:.1f}s)"
        )
        return {
            "id": self.id,
            "dataset": "whu_real",
            "isWHU": True,
            "label": self.label,
            "shortLabel": self.short_label,
            "description": self.description,
            "url": f"/models/{meta_path.name}",
            "format": "dsm_mesh",
            "gaussianCount": self.grid_w * self.grid_h * 2,  # triangle count for readout
            "sizeMB": total_mb,
            "cameraUp": [0, 1, 0],
            "initialView": self.initial_view,
            "recommendedPoiIds": self.recommended_pois,
            "isDefault": self.is_default,
        }


def main() -> None:
    t0 = time.time()
    old_catalog = json.loads((MODELS / "scenes_catalog.json").read_text(encoding="utf-8"))

    builders = [
        DSMBuilder(
            "whu_campus_real",
            "真实武大全景 · 实景三维模型",
            "武大实景全景",
            "3072×3072 实拍级正射纹理 + 连续高程网格（1.48×1.38 km，1:1 配准）",
            (533680.0, 535160.0, 3379380.0, 3380760.0),
            tex_w=3072,
            tex_h=2864,
            grid_w=384,
            grid_h=358,
            initial_view={"pos": [-9.5, 9.2, 11.8], "lookAt": [0.2, 0.5, -1.2], "fov": 50},
            recommended_pois=["gate", "wanlin", "library", "admin", "lingbo"],
            is_default=True,
        ),
        DSMBuilder(
            "whu_zone_sakura_library",
            "真实武大 · 樱顶与老图书馆精细区",
            "武大·樱顶老图",
            "2048px 超清纹理：樱花大道、老斋舍（樱花城堡）、老图书馆与九一二操场",
            (534220.0, 534740.0, 3380000.0, 3380420.0),
            tex_w=2048,
            tex_h=1656,
            grid_w=320,
            grid_h=258,
            initial_view={"pos": [-3.2, 4.8, 2.0], "lookAt": [0.4, 0.8, -3.5], "fov": 50},
            recommended_pois=["sakura", "laozhaishe", "library", "lixuelou"],
        ),
        DSMBuilder(
            "whu_zone_gate_wanlin",
            "真实武大 · 牌坊与万林艺术区",
            "武大·牌坊万林",
            "2048px 超清纹理：武大牌坊广场、起降点与万林艺术博物馆",
            (533740.0, 534460.0, 3379440.0, 3380040.0),
            tex_w=2048,
            tex_h=1708,
            grid_w=320,
            grid_h=266,
            initial_view={"pos": [-11.8, 5.2, 13.4], "lookAt": [-7.0, 0.4, 6.2], "fov": 50},
            recommended_pois=["gate", "wanlin"],
        ),
        DSMBuilder(
            "whu_zone_admin_lingbo",
            "真实武大 · 行政楼与东湖凌波门区",
            "武大·行政凌波",
            "2048px 超清纹理：行政楼、宋卿体育馆、九一二操场与东湖凌波门",
            (534480.0, 535140.0, 3379800.0, 3380740.0),
            tex_w=1728,
            tex_h=2048,
            grid_w=280,
            grid_h=332,
            initial_view={"pos": [1.5, 6.8, 6.2], "lookAt": [6.5, 0.6, -4.5], "fov": 50},
            recommended_pois=["admin", "songqing", "playground", "lingbo"],
        ),
    ]

    ge0 = min(b.e0 for b in builders)
    ge1 = max(b.e1 for b in builders)
    gn0 = min(b.n0 for b in builders)
    gn1 = max(b.n1 for b in builders)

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
            f.seek(offset_pts)

            ix0 = int((ge0 - offsets[0]) / scales[0])
            ix1 = int((ge1 - offsets[0]) / scales[0])
            iy0 = int((gn0 - offsets[1]) / scales[1])
            iy1 = int((gn1 - offsets[1]) / scales[1])
            iz0 = int((Z_MIN - offsets[2]) / scales[2])
            iz1 = int((Z_MAX - offsets[2]) / scales[2])

            read_pts = 0
            kept = 0
            while read_pts < num_pts:
                want = min(CHUNK_POINTS, num_pts - read_pts)
                arr = np.fromfile(f, dtype=dt, count=want)
                if len(arr) == 0:
                    break
                read_pts += len(arr)
                if STRIDE > 1:
                    arr = arr[::STRIDE]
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
                r = (sub["r"] >> 8).astype(np.uint8)
                g = (sub["g"] >> 8).astype(np.uint8)
                b = (sub["b"] >> 8).astype(np.uint8)
                kept += len(sub)
                for bld in builders:
                    bld.add_chunk(e, n, z, r, g, b)

            print(f"Scanned {las_path.name}: {read_pts:,} pts (sampled kept={kept:,}, {time.time() - ft0:.1f}s)")

    whu_entries = [b.export() for b in builders]
    nju_refs = [item for item in old_catalog if item.get("dataset") == "nju_demo"]
    catalog = whu_entries + nju_refs
    (MODELS / "scenes_catalog.json").write_text(
        json.dumps(catalog, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(f"Updated scenes_catalog.json with {len(catalog)} scenes in {time.time() - t0:.1f}s")


if __name__ == "__main__":
    main()
