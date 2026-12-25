"""Tree crowns for oblique and nadir flight. Units are metres in campus ENH.

The transparent atlas is synthetic, with two elevations and two nadir views.
Trunk and branches are explicit geometry. No camera-facing or runtime scripts.
"""

import numpy as np
from scipy import ndimage as nd
from whu_land import POIS, at, en

# UVs include the basal fork and avoid bleeding from neighboring atlas cells.
CELLS = (
    np.array(
        [[4, 36, 623, 548], [638, 23, 1250, 583], [5, 628, 620, 1248], [630, 623, 1248, 1248]], float
    )
    / 1254
)


def translated(xy, z):
    return np.concatenate([xy, z[..., None]], axis=-1)


def unit(t):
    return np.stack([np.cos(t), np.sin(t)], axis=-1)


def stems(batch, p, q, lo, hi, az):
    """Low-section tapered bole, capped by branches at the top, buried at the bottom."""
    u = q - p
    u /= np.linalg.norm(u, axis=1, keepdims=True)
    s = np.cross(u, [1.0, 0, 0])
    s /= np.linalg.norm(s, axis=1, keepdims=True)
    t = np.cross(u, s)
    theta = az[:, None] + np.arange(3) * 2 * np.pi / 3
    off = s[:, None, :] * np.cos(theta)[:, :, None] + t[:, None, :] * np.sin(theta)[:, :, None]
    vertices = np.concatenate(
        [p[:, None, :] + off * lo[:, None, None], q[:, None, :] + off * hi[:, None, None]], axis=1
    )
    tri = np.array([[0, 1, 4], [0, 4, 3], [1, 2, 5], [1, 5, 4], [2, 0, 3], [2, 3, 5]])
    faces = tri[None] + np.arange(len(p))[:, None, None] * 6
    bark_uv = np.array([[0, 1], [0.48, 1], [1, 1], [0, 0], [0.48, 0], [1, 0]])
    batch.add(vertices.reshape(-1, 3), faces.reshape(-1, 3), np.tile(bark_uv, (len(p), 1)))


def build(batches, rng, xy, height, top, bottom, radius, depth, rgb):
    n = len(xy)
    # Orthophoto-driven tint. The atlas already includes local leaf lighting.
    # Keep the original JPEG unmodified. Convert color multipliers to linear RGB.
    color = np.column_stack([at(nd.gaussian_filter(c, 2.25), xy) for c in rgb])
    warmth = np.clip((color[:, 0] - color[:, 1] + 8) / 25, 0, 1)
    light = np.clip(0.76 + (color[:, 1] - 73) / 150, 0.64, 1.08)
    tint = np.stack([0.82 + 0.21 * warmth, 0.995 - 0.29 * warmth, 1.01 - 0.08 * warmth], axis=1)
    tint *= light[:, None] * rng.uniform(0.93, 1.055, (n, 1))
    tint = np.clip(tint, 0.37, 1) ** 2.15
    az = rng.uniform(-np.pi, np.pi, n)
    style = (rng.random(n) < (0.39 + 0.32 * warmth)).astype(int)
    clearance = np.min(np.c_[xy - [-700, -580], [730, 630] - xy], axis=1)
    radius = np.minimum(radius * 1.03, clearance / 1.68)
    depth = np.minimum(depth, height - 2.1)
    branchbase = top - depth
    b = batches["Canopy"]
    colors = []

    def add(vertices, faces, st, cells, brightness, ids):
        size = len(st)
        uv = np.broadcast_to(np.array(st, dtype=float), (len(ids), size, 2)).copy()
        mirror = rng.random(len(ids)) < 0.5
        uv[mirror, :, 0] = 1 - uv[mirror, :, 0]
        rects = CELLS[cells]
        uv = rects[:, None, :2] + uv * (rects[:, None, 2:] - rects[:, None, :2])
        fs = np.asarray(faces)[None, :, :] + np.arange(len(ids))[:, None, None] * size
        b.add(vertices.reshape(-1, 3), fs.reshape(-1, 3), uv.reshape(-1, 2))
        colors.append((tint[ids, None, :] * np.array(brightness)[None, :, None]).reshape(-1, 3))

    # Three intersecting but independently skewed foliage profiles meet the trunk.
    # Differences in rotation, crown depth and lean break up the silhouette.
    all_ids = np.arange(n)
    for j in range(3):
        theta = az + j * np.pi / 3 + rng.uniform(-0.12, 0.12, n)
        axis = unit(theta)
        width = radius * rng.uniform(0.86, 1.095, n)
        base = axis * width[:, None]
        lean = radius[:, None] * unit(theta + np.pi / 2) * rng.uniform(-0.22, 0.22, (n, 1))
        dz = depth * rng.uniform(-0.024, 0.053, n)
        vertices = np.stack(
            [
                translated(xy - base, branchbase),
                translated(xy + base, branchbase),
                translated(xy + base + lean, top - dz),
                translated(xy - base + lean, top - dz),
            ],
            axis=1,
        )
        cells = style if j < 2 else rng.integers(0, 2, n)
        add(
            vertices,
            [[0, 1, 2], [0, 2, 3]],
            [(0, 1), (1, 1), (1, 0), (0, 0)],
            cells,
            [0.74, 0.74, 1, 1],
            all_ids,
        )

    # A curved upper crown is visible across the full hemisphere. Its apex is
    # constrained to the LAS envelope and physically supports nadir label hits.
    chart = np.array([[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [0, 0]])
    t = az + rng.uniform(-0.5, 0.5, n)
    ex = unit(t) * (radius * rng.uniform(0.83, 1.02, n))[:, None]
    ey = unit(t + np.pi / 2) * (radius * rng.uniform(0.8, 1.01, n))[:, None]
    xy1 = xy[:, None] + ex[:, None] * chart[None, :, 0:1] + ey[:, None] * chart[None, :, 1:2]
    ages = 0.12 + rng.uniform(0.14, 0.29, (n, 9)) * np.linalg.norm(chart, axis=1)[None, :]
    # The last two locations are directly constrained by measured canopy POIs.
    ages[-2:, -1] = 0
    dz = depth[:, None] * ages
    add(
        translated(xy1, top[:, None] - dz),
        [[i, (i + 1) % 8, 8] for i in range(8)],
        0.5 + chart * [0.5, -0.5],
        style + 2,
        [0.75, 0.95, 0.78, 0.91, 0.84, 0.95, 0.8, 0.94, 1],
        all_ids,
    )

    # Keep extra woody structure and lateral leaf masses close to the tour.
    dist = np.min(np.stack([np.linalg.norm(xy - en(p)[:2], axis=1) for p in POIS]), axis=0)
    hero = np.where(dist < 85)[0]
    print("Detailed trees", len(hero), flush=True)
    wood = batches["Bark"]
    r = np.clip(height * 0.021, 0.125, 0.345)
    trunklean = np.minimum(height * 0.04, 0.59)[:, None] * unit(az + 0.83)
    roots = translated(xy + trunklean, bottom - 2.65)
    shoulder = translated(xy, branchbase + 0.29 * depth)
    stems(wood, roots, shoulder, r * 1.16, r * 0.56, az)
    # Model forks instead of duplicating entire crowns. Tips penetrate the
    # irregular offset clusters, so gaps between branches remain visible.
    for j in range(3):
        t = az[hero] + j * 2 * np.pi / 3 + rng.uniform(-0.27, 0.27, len(hero))
        arm = unit(t)
        transverse = unit(t + np.pi / 2)
        rr = radius[hero, None]
        fork = xy[hero] + arm * rr * rng.uniform(0.24, 0.42, (len(hero), 1))
        low = branchbase[hero] + depth[hero] * rng.uniform(0.008, 0.17, len(hero))
        zh = np.minimum(branchbase[hero] - 0.18, np.maximum(bottom[hero] + 1.6, low - 0.24 * depth[hero]))
        a = (zh - roots[hero, 2]) / (shoulder[hero, 2] - roots[hero, 2])
        start = roots[hero] + a[:, None] * (shoulder[hero] - roots[hero])
        end = translated(fork, low + 0.23 * depth[hero])
        elbow = 0.54 * start + 0.46 * end
        elbow[:, :2] += transverse * rr * 0.055
        elbow[:, 2] += 0.045 * depth[hero]
        stems(wood, start, elbow, r[hero] * 0.67, r[hero] * 0.49, t)
        stems(wood, elbow, end, r[hero] * 0.5, r[hero] * 0.19, t)
        span = transverse * rr * rng.uniform(0.36, 0.61, (len(hero), 1))
        tip = fork + arm * rr * rng.uniform(0.32, 0.56, (len(hero), 1))
        high = np.minimum(top[hero] - 0.23, low + depth[hero] * rng.uniform(0.48, 0.78, len(hero)))
        vertices = np.stack(
            [
                translated(fork - span, low),
                translated(fork + span, low),
                translated(tip + span, high),
                translated(tip - span, high),
            ],
            axis=1,
        )
        add(
            vertices,
            [[0, 1, 2], [0, 2, 3]],
            [(0, 1), (1, 1), (1, 0), (0, 0)],
            rng.integers(0, 2, len(hero)),
            [0.65, 0.65, 0.99, 0.99],
            hero,
        )
    # Irregular upper side sprays interrupt the outline of the broad crown
    # when the camera passes below a canopy at a shallow angle.
    for j in range(2):
        t = az[hero] + np.pi * j + rng.uniform(-0.73, 0.73, len(hero))
        mid = xy[hero] + unit(t) * rr * rng.uniform(0.12, 0.48, (len(hero), 1))
        span = unit(t + np.pi * 0.5) * rr * rng.uniform(0.45, 0.75, (len(hero), 1))
        low = top[hero] - depth[hero] * rng.uniform(0.5, 0.77, len(hero))
        high = top[hero] - depth[hero] * rng.uniform(-0.018, 0.105, len(hero))
        vertices = np.stack(
            [
                translated(mid - span, low),
                translated(mid + span, low),
                translated(mid + span * 1.08, high),
                translated(mid - span * 1.08, high),
            ],
            axis=1,
        )
        add(
            vertices,
            [[0, 1, 2], [0, 2, 3]],
            [(0, 1), (1, 1), (1, 0), (0, 0)],
            rng.integers(0, 2, len(hero)),
            [0.7, 0.7, 1, 1],
            hero,
        )
    b.tint = np.concatenate(colors)
    # Soft footprint and directional tree shadows are baked at terrain
    # vertices only. The original orthophoto and all building UVs stay intact.
    ground = batches["Terrain"]
    ground.shade = np.ones(len(ground.v))
    x0, y0, z0 = np.array(ground.v).T
    from scipy.spatial import cKDTree

    terrain = cKDTree(np.c_[x0, y0])
    for dx, dy, strength, size in [(0, 0, 0.32, 0.62), (0.34, 0.46, 0.36, 0.86)]:
        centers = xy + height[:, None] * [dx, dy]
        spread = radius * size
        nearby = terrain.query_ball_point(centers, spread * 2.3)
        for q, s, ids in zip(centers, spread, nearby):
            if len(ids):
                dist2 = (x0[ids] - q[0]) ** 2 + (y0[ids] - q[1]) ** 2
                ground.shade[ids] *= 1 - strength * np.exp(-dist2 / (2 * s * s))
    ground.shade = np.maximum(0.48, ground.shade)
    return len(hero)
