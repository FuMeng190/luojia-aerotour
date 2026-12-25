"""Estimate facade colours from the local coloured LAS returns.

Read-only streaming. Only wall-aligned aggregate colour grids may be cached in
RAM. No scan file, point list, ortho image or source mesh is written here.
"""

import json
import struct
import numpy as np
from scipy import ndimage as nd
from whu_lidar import SRC
from whu_land import ORG, SHAPE, at

MATERIALS = ("Windows", "Arcade", "Glass", "Marble")
BLOCKS_X = 358
RES = 8


def panels(batches):
    """Find the rectangular, upright wall faces. Grouped per material, before hard-edge splitting."""
    out = []
    for name in MATERIALS:
        b = batches[name]
        v = np.asarray(b.v)
        for k in range(0, len(v) - 3, 4):
            a, b1, c, d = v[k : k + 4]
            w = np.linalg.norm(b1[:2] - a[:2])
            if w < 0.1 or min(c[2], d[2]) - a[2] < 0.2 or abs(a[2] - b1[2]) > 0.02:
                continue
            if np.linalg.norm(d[:2] - a[:2]) > 0.001 or np.linalg.norm(c[:2] - b1[:2]) > 0.001:
                continue
            out.append((name, k, a[:2], b1[:2], a[2], max(c[2], d[2])))
    # The Paifang is a pierced, narrow composition rather than a solid facade.
    # Gather both elevations for the carving and plinth palette.
    c = np.array([-603.7505, -498.358])
    a = np.array([np.cos(-0.875), np.sin(-0.875)])
    out.append(("Gate", 0, c - 8 * a, c + 8 * a, 11.62, 21.76))
    return out


def voxelize(walls, d):
    lower = np.full(SHAPE, 160.0, "f")
    upper = np.zeros(SHAPE, "f")
    for name, k, a, b, h, top in walls:
        xy = (np.linspace(a, b, max(2, int(3 * np.linalg.norm(b - a)))) + ORG).astype(int)
        x = xy[:, 0].clip(0, 1429)
        y = xy[:, 1].clip(0, 1209)
        np.minimum.at(lower, (y, x), h)
        np.maximum.at(upper, (y, x), top)
    lower = np.maximum(nd.minimum_filter(lower, 11) - 0.4, d["dtm"] + 0.42)
    upper = nd.maximum_filter(upper, 11) + 0.5
    # Aggregate into sparse, local 12.5 cm voxels. Each 4 m block is indexed
    # separately so that lookup time depends only on the wall's neighbourhood.
    tiles = []
    colours = []
    stats = []
    for i in (1, 2, 3, 4):
        with (SRC / f"{i}.las").open("rb") as f:
            hd = f.read(375)
            start, _, form, step, n = struct.unpack_from("<IIBHI", hd, 96)
            if not n:
                (n,) = struct.unpack_from("<Q", hd, 247)
            sx, sy, sz, xe, yn, zh, x1, x0, y1, y0, _, _ = struct.unpack_from("<12d", hd, 131)
            assert hd[:4] == b"LASF" and (form, step) in ((3, 34), (8, 38))
            row = dict(file=f"{i}.las", format=form, wallCandidates=0)
            stats.append(row)
            if x0 > 535180 or x1 < 533750 or y0 > 3380680 or y1 < 3379470:
                row["status"] = "outside extent"
                continue
            off = 28 if form == 3 else 30
            dtype = np.dtype(
                dict(
                    names=["x", "y", "z", "rgb"],
                    offsets=[0, 4, 8, off],
                    formats=["<i4", "<i4", "<i4", ("<u2", 3)],
                    itemsize=step,
                )
            )
            f.seek(start)
            for j in range(0, n, 2200000):
                count = min(2200000, n - j)
                pts = np.fromfile(f, dtype, count)
                if len(pts) != count:
                    raise IOError("Short LAS read")
                x = np.floor((pts["x"] * sx + (xe - 533750)) * RES).astype("i4")
                y = np.floor((pts["y"] * sy + (yn - 3379470)) * RES).astype("i4")
                h = pts["z"] * sz + zh
                ix = np.where(
                    (x >= 0) & (x < 1430 * 8) & (y >= 0) & (y < 1210 * 8) & (h > 0) & (h < 128)
                )[0]
                if not len(ix):
                    continue
                X, Y = x[ix] >> 3, y[ix] >> 3
                ix = ix[(h[ix] >= lower[Y, X]) & (h[ix] < upper[Y, X])]
                if not len(ix):
                    continue
                rgb = pts["rgb"][ix]
                if np.any(rgb & 255):
                    raise ValueError("RGB encoding changed: expected 8 high bits")
                rgb = rgb >> 8
                r, g, b = rgb.T.astype("i2")
                good = (r + g + b > 80) & (r + g + b < 749) & (g < np.maximum(r, b) + 13) & (g < r + 26)
                x, y, z = x[ix[good]], y[ix[good]], (h[ix[good]] * 8).astype("i4")
                rgb = rgb[good]
                row["wallCandidates"] += len(z)
                tile = ((y >> 5) * BLOCKS_X + (x >> 5)).astype("i8")
                key = tile * 1048576 + ((x & 31) << 15) + ((y & 31) << 10) + z
                uniq, inv, cnt = np.unique(key, return_inverse=True, return_counts=True)
                color = np.column_stack([np.bincount(inv, c) / cnt for c in rgb.T])
                tiles.append(uniq)
                colours.append(np.rint(color).astype("u1"))
                if j % 110000000 == 0:
                    print("Wall RGB", row, flush=True)
        print("Wall RGB", row, flush=True)
    key = np.concatenate(tiles)
    rgb = np.concatenate(colours)
    del tiles, colours
    tile = (key >> 20).astype("i4")
    idx = np.argsort(tile, kind="stable")
    starts = np.r_[0, np.cumsum(np.bincount(tile, minlength=303 * BLOCKS_X))]
    print("Wall RGB voxels", len(idx), flush=True)
    return key[idx], rgb[idx], starts, stats


def neighborhood(grid, a, b):
    keys, c, starts, _ = grid
    w = np.linalg.norm(b - a)
    e = (b - a) / w
    normal = np.array([e[1], -e[0]])
    centers = np.linspace(a, b, int(w / 2) + 2) + ORG
    xx, yy = (centers // 4).astype(int).T
    x, y = np.mgrid[-2:3, -2:3]
    ix, iy = xx[:, None] + x.ravel(), yy[:, None] + y.ravel()
    valid = (ix >= 0) & (ix < BLOCKS_X) & (iy >= 0) & (iy < 303)
    buckets = np.unique(iy[valid] * BLOCKS_X + ix[valid])
    start = starts[buckets]
    stop = starts[buckets + 1]
    ix = np.concatenate([np.arange(i, j) for i, j in zip(start, stop) if j > i] + [np.array([], int)])
    ids = keys[ix]
    block = ids >> 20
    x = ((block % BLOCKS_X) * 32 + ((ids >> 15) & 31) + 0.5) / 8 - ORG[0] - a[0]
    y = ((block // BLOCKS_X) * 32 + ((ids >> 10) & 31) + 0.5) / 8 - ORG[1] - a[1]
    h = ((ids & 1023) + 0.5) / 8
    return x * e[0] + y * e[1], x * normal[0] + y * normal[1], h, c[ix]


def project(grid, walls, d, path):
    """Robust local alignment: fit wall offset using support across height, not roof density."""
    out = {}
    meta = []
    accepted = 0
    for j, (name, k, a, b, low, top) in enumerate(walls):
        length = np.linalg.norm(b - a)
        scale = 8 if name != "Windows" else 5
        width = max(1, round(scale * length))
        height = max(1, round(scale * (top - low)))
        along, depth, z, c = neighborhood(grid, a, b)
        hit = (along >= 0) & (along < length) & (z > low) & (z < top) & (abs(depth) < 4.5)
        along, depth, z, c = along[hit], depth[hit], z[hit], c[hit]
        # Ignore horizontal ledges, ground and roofs when locating the vertical plane.
        lookup = np.linspace(a, b, int(length) + 2)
        floor = at(d["dtm"], lookup)
        base = np.interp(along, np.linspace(0, length, len(lookup)), floor)
        active = (z > np.maximum(low + 0.35, base + 1.15)) & (z < top - 0.82)
        bins = np.arange(-36, 37) / 8
        hist = np.histogram2d(depth[active], z[active], bins=(bins, np.linspace(low, top, 12)))[0]
        score = np.sqrt(hist).sum(1) * np.exp(-0.5 * ((bins[:-1] + 0.0625) / 2.65) ** 2)
        offset = bins[nd.gaussian_filter1d(score, 1.52).argmax()] + 0.0625 if score.max() > 0 else 0.0
        cutoff = 1.15 if name == "Gate" else 0.66
        valid = (abs(depth - offset) < cutoff) & (z > base + 0.35)
        pix = ((top - z[valid]) * (height / (top - low))).astype(int) * width + (
            along[valid] * (width / length)
        ).astype(int)
        weight = np.exp(-0.5 * ((depth[valid] - offset) / 0.38) ** 2)
        count = np.bincount(pix, weight, minlength=width * height)
        colors = np.column_stack([np.bincount(pix, v * weight, minlength=len(count)) for v in c[valid].T])
        im = np.zeros((len(count), 4), "u1")
        im[:, :3] = np.rint(colors / np.maximum(1e-7, count)[:, None])
        im[:, 3] = np.clip(count * 120, 0, 255)
        img = im.reshape(height, width, 4)
        out[f"{name}{k}"] = img
        accepted += len(pix)
        meta.append([name, k, round(offset, 4), len(pix), round(float((count > 0.15).mean()), 4)])
        if j % 500 == 0:
            print("Projected", j, "of", len(walls), accepted, flush=True)
    summary = dict(las=grid[3], projectedSamples=accepted, panels=meta)
    out["info"] = np.array(json.dumps(summary))
    np.savez(path, **out)
    print("Projected", len(walls), "into", path, flush=True)


def build_rgb(batches, d, path):
    walls = panels(batches)
    grid = voxelize(walls, d)
    project(grid, walls, d, path)


if __name__ == "__main__":
    from whu_land import prepare
    from whu_architecture import batches, architecture
    from pathlib import Path
    import sys

    d = prepare(Path(sys.argv[1]))
    architecture(d)
    build_rgb(batches, d, Path(sys.argv[2]))
