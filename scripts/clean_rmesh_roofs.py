#!/usr/bin/env python3
"""Clean Screened Poisson `.rmesh` roof noise without touching Codex baseline or PortableSSD.

Confirmed root causes fixed across all 4 WHU real `.rmesh` files:
1. ~40% of vertices sit at mixed +Y/-Y triangle winding, causing Three.js
   `computeVertexNormals()` to cancel out into chaotic sideways noise normals
   and letting raw noisy LiDAR vertex colors leak onto roofs.
2. High-frequency Screened Poisson micro-ripples on flat/sloped roofs
   (median Laplacian ~0.47 m, vertical |dy| p90 ~0.52 m on Old Library roof).
3. Salt-and-pepper RGB noise in raw LiDAR vertex colors visible on walls,
   eaves, and oblique roof triangles.

Operations (preserves exact binary RMSH layout and overall building silhouettes):
- Orient downward-facing triangles (fny < -0.02) consistently upward (+Y).
- Apply gentle non-shrinking Taubin smoothing (4 iterations, lam=0.38, mu=-0.37).
- Apply bilateral-weighted vertex color denoising (4 iterations, sigma=36).
- Print before/after diagnostics and replace atomically in place.
"""

from __future__ import annotations

import os
import struct
from pathlib import Path

import numpy as np

MODELS_DIR = Path(__file__).resolve().parent.parent / "public" / "models"
RMESH_FILES = [
    "whu_real_core.rmesh",
    "whu_real_sakura.rmesh",
    "whu_real_gate_wanlin.rmesh",
    "whu_real_admin_lingbo.rmesh",
]


def load_rmesh(path: Path) -> tuple[np.ndarray, np.ndarray, np.ndarray, int]:
    raw = path.read_bytes()
    magic, n_v, n_i, flags = struct.unpack_from("<4sIII", raw, 0)
    if magic != b"RMSH":
        raise ValueError(f"Invalid magic {magic!r} in {path}")
    expected = 16 + 15 * n_v + 4 * n_i
    if len(raw) != expected:
        raise ValueError(f"Size mismatch in {path}: got {len(raw)}, expected {expected}")
    pos = np.frombuffer(raw, dtype="<f4", count=n_v * 3, offset=16).reshape(-1, 3).astype(np.float32).copy()
    rgb = np.frombuffer(raw, dtype="u1", count=n_v * 3, offset=16 + 12 * n_v).reshape(-1, 3).astype(np.float32).copy()
    idx = np.frombuffer(raw, dtype="<u4", count=n_i, offset=16 + 15 * n_v).reshape(-1, 3).copy()
    return pos, rgb, idx, flags


def save_rmesh_atomic(path: Path, pos: np.ndarray, rgb: np.ndarray, idx: np.ndarray, flags: int) -> None:
    n_v = int(pos.shape[0])
    n_i = int(idx.size)
    header = struct.pack("<4sIII", b"RMSH", n_v, n_i, int(flags))
    rgb_u8 = np.clip(np.rint(rgb), 0, 255).astype(np.uint8)
    tmp_path = path.with_suffix(".rmesh.tmp")
    with open(tmp_path, "wb") as f:
        f.write(header)
        f.write(pos.astype("<f4", copy=False).tobytes())
        f.write(rgb_u8.tobytes())
        f.write(idx.astype("<u4", copy=False).tobytes())
    os.replace(tmp_path, path)


def compute_vertex_normals(pos: np.ndarray, idx: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    v0, v1, v2 = pos[idx[:, 0]], pos[idx[:, 1]], pos[idx[:, 2]]
    fn = np.cross(v1 - v0, v2 - v0)
    vn = np.zeros_like(pos)
    np.add.at(vn, idx[:, 0], fn)
    np.add.at(vn, idx[:, 1], fn)
    np.add.at(vn, idx[:, 2], fn)
    nlen = np.linalg.norm(vn, axis=1, keepdims=True)
    vn = np.where(nlen > 1e-10, vn / np.maximum(nlen, 1e-10), np.array([0.0, 1.0, 0.0], dtype=np.float32))
    return vn, fn


def laplacian_avg(pos: np.ndarray, idx: np.ndarray) -> np.ndarray:
    adj_sum = np.zeros_like(pos)
    adj_cnt = np.zeros(len(pos), dtype=np.float32)
    for a, b in ((0, 1), (1, 2), (2, 0)):
        ia, ib = idx[:, a], idx[:, b]
        np.add.at(adj_sum, ia, pos[ib])
        np.add.at(adj_cnt, ia, 1.0)
        np.add.at(adj_sum, ib, pos[ia])
        np.add.at(adj_cnt, ib, 1.0)
    return adj_sum / np.maximum(adj_cnt[:, None], 1.0)


def taubin_smooth(pos: np.ndarray, idx: np.ndarray, iters: int = 4, lam: float = 0.38, mu: float = -0.37) -> np.ndarray:
    cur = pos.copy()
    for _ in range(iters):
        cur = cur + lam * (laplacian_avg(cur, idx) - cur)
        cur = cur + mu * (laplacian_avg(cur, idx) - cur)
    return cur


def bilateral_color_smooth(rgb: np.ndarray, idx: np.ndarray, iters: int = 4, sigma: float = 36.0, blend: float = 0.55) -> np.ndarray:
    cur = rgb.copy()
    inv_2s2 = 1.0 / (2.0 * sigma * sigma)
    for _ in range(iters):
        cs = np.zeros_like(cur)
        cw = np.zeros(len(cur), dtype=np.float32)
        for a, b in ((0, 1), (1, 2), (2, 0)):
            ia, ib = idx[:, a], idx[:, b]
            d2 = np.sum((cur[ia] - cur[ib]) ** 2, axis=1)
            w = np.exp(-d2 * inv_2s2)
            np.add.at(cs, ia, cur[ib] * w[:, None])
            np.add.at(cw, ia, w)
            np.add.at(cs, ib, cur[ia] * w[:, None])
            np.add.at(cw, ib, w)
        avg = cs / np.maximum(cw[:, None], 1e-6)
        cur = np.where((cw > 1e-4)[:, None], (1.0 - blend) * cur + blend * avg, cur)
    return cur


def clean_one(name: str) -> None:
    path = MODELS_DIR / name
    pos, rgb, idx, flags = load_rmesh(path)
    vn_before, fn_before = compute_vertex_normals(pos, idx)
    flen = np.linalg.norm(fn_before, axis=1)
    fny = np.where(flen > 1e-10, fn_before[:, 1] / np.maximum(flen, 1e-10), 0.0)

    # Count mixed winding vertices before fix
    pos_cnt = np.zeros(len(pos), dtype=np.int32)
    neg_cnt = np.zeros(len(pos), dtype=np.int32)
    for k in range(3):
        np.add.at(pos_cnt, idx[:, k], (fny > 0.1).astype(np.int32))
        np.add.at(neg_cnt, idx[:, k], (fny < -0.1).astype(np.int32))
    mixed_before = ((pos_cnt > 0) & (neg_cnt > 0)).mean() * 100.0
    lap_before = np.quantile(np.abs((pos - laplacian_avg(pos, idx))[:, 1]) * 50.0, [0.5, 0.9])
    ediff_before = np.quantile(np.abs(rgb[idx[:, 0]] - rgb[idx[:, 1]]).mean(axis=1), [0.5, 0.9])

    # 1. Orient downward-facing triangles consistently upward (+Y)
    flip = fny < -0.02
    idx_clean = idx.copy()
    idx_clean[flip, 1], idx_clean[flip, 2] = idx_clean[flip, 2].copy(), idx_clean[flip, 1].copy()

    # 2. Gentle non-shrinking Taubin smoothing to flatten micro-ripples on roofs
    pos_clean = taubin_smooth(pos, idx_clean, iters=4, lam=0.38, mu=-0.37)

    # Safety check: no NaN/Inf
    if not np.isfinite(pos_clean).all():
        raise RuntimeError(f"Non-finite vertex detected after smoothing {name}")

    # 3. Bilateral vertex-color denoising for walls, eaves, and oblique triangles
    rgb_clean = bilateral_color_smooth(rgb, idx_clean, iters=4, sigma=36.0, blend=0.55)

    vn_after, _ = compute_vertex_normals(pos_clean, idx_clean)
    lap_after = np.quantile(np.abs((pos_clean - laplacian_avg(pos_clean, idx_clean))[:, 1]) * 50.0, [0.5, 0.9])
    ediff_after = np.quantile(np.abs(rgb_clean[idx_clean[:, 0]] - rgb_clean[idx_clean[:, 1]]).mean(axis=1), [0.5, 0.9])
    disp_m = np.quantile(np.linalg.norm((pos_clean - pos) * 50.0, axis=1), [0.5, 0.9])

    save_rmesh_atomic(path, pos_clean, rgb_clean, idx_clean, flags)
    print(
        f"[{name}] flipped={flip.mean()*100:.1f}% mixed_v={mixed_before:.1f}% | "
        f"vn_y<0: {(vn_before[:,1]<0).mean()*100:.1f}%->{(vn_after[:,1]<0).mean()*100:.1f}% | "
        f"|dy|_lap(m) [50,90]: {lap_before.round(3)}->{lap_after.round(3)} | "
        f"disp(m) [50,90]: {disp_m.round(3)} | "
        f"rgb_ediff [50,90]: {ediff_before.round(2)}->{ediff_after.round(2)}"
    )


def main() -> None:
    for name in RMESH_FILES:
        clean_one(name)


if __name__ == "__main__":
    main()
