"""Facade-specific material baking. RGB is a colour reference, never raw point rendering."""

import json
from collections import defaultdict
import cv2
import numpy as np
from scipy.spatial import cKDTree
from scipy import ndimage as nd
from whu_land import rings, at
from whu_wall_rgb import panels

SIZE = 4096
PAD = 4


def palette(z):
    rgb = z[:, :, :3].astype("f")
    # Very dark returns are often window interiors. Suppress foliage, specular
    # glare and shadow colour casts before recovering the masonry palette.
    mask = (z[:, :, 3] > 12) & (rgb.mean(2) > 46) & (np.ptp(rgb, axis=2) < 79)
    pixels = rgb[mask]
    if not len(pixels):
        return None, 0
    light = pixels.mean(1)
    lo, hi = np.quantile(light, [0.48, 0.9])
    return np.median(pixels[(light >= lo) & (light <= hi)], axis=0) if np.any(
        (light >= lo) & (light <= hi)
    ) else np.median(pixels, axis=0), len(pixels)


def material_reference(batches, d, z):
    pts = []
    owner = []
    for key, b in d["buildings"].items():
        for ring in rings(b["poly"]):
            for a, v in zip(ring, np.roll(ring, -1, axis=0)):
                points = np.linspace(a, v, max(2, int(np.linalg.norm(v - a))))
                pts.extend(points)
                owner.extend([key] * len(points))
    tree = cKDTree(pts)
    groups = defaultdict(list)
    result = []
    for name, k, a, b, low, hi in panels(batches):
        mid = (a + b) * 0.5
        building = owner[tree.query(mid)[1]] if name != "Gate" else "1389860246"
        img = z[f"{name}{k}"]
        pal, count = palette(img)
        mass = np.linalg.norm(b - a) * (hi - low)
        item = dict(
            name=name,
            k=k,
            a=a,
            b=b,
            base=low,
            h=hi - low,
            w=np.linalg.norm(b - a),
            key=building,
            pal=pal,
            count=count,
            area=mass,
        )
        groups[building].append(item)
        result.append(item)
    for key, rows in groups.items():
        samples = [row["pal"] for row in rows if row["count"] >= 20]
        fallback = np.array([177, 169, 156]) if rows[0]["name"] == "Arcade" else np.array([172, 170, 164])
        if samples:
            weights = [min(row["count"], 2400) ** 0.65 for row in rows if row["count"] >= 20]
            raw = np.average(samples, weights=weights, axis=0)
        else:
            raw = fallback
        for row in rows:
            q = row["count"]
            weight = min(0.59, q / (q + 320))
            local = (1 - weight) * raw + weight * (raw if q == 0 else row["pal"])
            # Counter some exposure differences, keeping genuine red brick,
            # grey concrete and creamy limestone colour differences.
            lum = local.mean()
            luma = np.clip(0.64 * lum + 52, 99, 202)
            chroma = (local - lum) * 1.13
            row["reference"] = np.clip(luma + chroma, 65, 223)
            row["sampled"] = len(samples) > 0
    return result, groups, tree, np.asarray(owner)


def pack(rows):
    """Shelf pack complete elevations with edge gutters for mip mapping."""
    for ppm in np.arange(14.0, 2.0, -0.2):
        sizes = [
            (max(5, int(p["h"] * ppm)) + 2 * PAD, max(4, int(p["w"] * ppm)) + 2 * PAD, i)
            for i, p in enumerate(rows)
        ]
        if sum(h * w for h, w, i in sizes) > SIZE * (SIZE - 12):
            continue
        x, y, line = 0, 12, 0
        coords = []
        for h, w, i in sorted(sizes, reverse=True):
            if x + w > SIZE:
                y += line
                x = line = 0
            if y + h > SIZE or w > SIZE:
                break
            line = max(line, h)
            coords.append((i, x + PAD, y + PAD, w - 2 * PAD, h - 2 * PAD))
            x += w
        if len(coords) == len(rows):
            return coords, round(float(ppm), 2)
    raise RuntimeError("Facade atlas overflow")


def resize(im, x, y):
    return cv2.resize(im, (x, y), interpolation=cv2.INTER_LINEAR)


def colour_field(im, p, w, h):
    """Normalized convolution with a local confidence weight. No raw sample speckles."""
    rgb = im[:, :, :3].astype("f")
    coverage = np.minimum(im[:, :, 3] / 120.0, 1.0).astype("f")
    coverage *= (np.ptp(rgb, axis=2) < 85) & (rgb.mean(2) > 36)
    coarse_w = max(2, round(p["w"]))
    coarse_h = max(2, round(p["h"]))
    sums = np.dstack([rgb * coverage[:, :, None], coverage])
    avg = cv2.resize(sums, (coarse_w, coarse_h), interpolation=cv2.INTER_AREA)
    smooth = cv2.GaussianBlur(avg, (0, 0), 0.88, borderType=cv2.BORDER_REPLICATE)
    confidence = smooth[:, :, 3:4]
    avg = smooth[:, :, :3] / np.maximum(confidence, 0.001)
    ref = p["reference"]
    actual = p["pal"] if p["pal"] is not None else ref
    offset = (avg - actual).clip(-81, 50)
    # Limit tonal absorption from window glass and deep recesses.
    offset = offset * 0.38 + offset.mean(2, keepdims=True) * 0.08
    field = ref + offset * (confidence / (confidence + 0.054))
    return resize(field.astype("f"), w, h)


def surface(p, im, width, height, rng):
    """Make relief, stone joints, sill weathering and glazing at architectural scale."""
    name = p["name"]
    detailed = name != "Windows"
    # Supersample very small windows to avoid broken bars and sub-pixel holes.
    aa = 2 if detailed else 3
    w, h = width * aa, height * aa
    wall = colour_field(im, p, w, h)
    if name == "Arcade":
        wall = wall * 0.86 + np.array([168, 158, 141], dtype="f") * 0.14
    if name == "Marble":
        wall = 0.58 * wall + 0.42 * np.array([209, 209, 200], dtype="f")
    u = (np.arange(w, dtype="f") + 0.5)[None, :] / w
    v = (np.arange(h, dtype="f") + 0.5)[:, None] / h
    X, Y = u * p["w"], v * p["h"]
    seed = int(p["key"]) % 7
    arc = name == "Arcade"
    facade = name in ("Windows", "Arcade")
    spacing = 3.52 if arc else [3.52, 3.9, 3.3, 3.18, 3.87, 3.37, 3.45][seed]
    levels = max(1, round(p["h"] / (3.83 if arc else 3.44)))
    bays = max(1, round(p["w"] / spacing))
    mid = (p["a"] + p["b"]) / 2
    dorm = arc and p["key"] in ("1389536028", "1389536029", "1389536030", "1389536031") and p["w"] > 28
    if dorm:
        # Match downstream piers at 3% and 97% of the facade width.
        bays = round(p["w"] / 3.8)
    entrance = arc and np.linalg.norm(mid - [-76.45, 242.03]) < 0.8
    if entrance:
        levels = 4
    idx = np.floor(u * bays).astype(int)
    idy = np.floor(v * levels).astype(int)
    x = (((u - 0.03) / 0.94 if dorm else u) * bays) % 1 - 0.5
    y = (v * levels) % 1
    # Joint pattern, stone block tone and directional runoff.
    course = 0.46 if arc else (0.93 if name == "Marble" else 0.72)
    row = np.floor(Y / course)
    sx = (X / (course * 2.16) + row * 0.5) % 1
    sy = (Y / course) % 1
    grit = resize(
        rng.normal(size=(max(2, round(p["h"] * 0.72)), max(2, round(p["w"] * 1.25)))).astype("f"), w, h
    )
    streaks = resize(rng.normal(size=(2, max(2, round(p["w"] * 6)))).astype("f"), w, h)
    variation = rng.normal(0, 1.9, (h, w)).astype("f") + 4.3 * grit + streaks * 2.4
    variation += 2.9 * np.sin(row * 82.83 + np.floor(X / (course * 2.16) + row * 0.5) * 91.62)
    variation -= np.where((sx < 0.029) | (sy < 0.045), 14, 0)
    variation += np.where((sy >= 0.045) & (sy < 0.08), 7, 0)
    # Deep eave shadow, softer grade staining and reflected ambient sky light.
    exposure = 1 - 0.29 * np.exp(-Y / 0.86) - 0.19 * np.exp(-(p["h"] - Y) / 2)
    exposure = exposure * (1 - 0.095 * np.exp(-np.minimum(X, p["w"] - X) / 0.6))
    wall += variation[:, :, None]
    if name == "Glass":
        col = wall * np.array([0.39, 0.48, 0.52], dtype="f")
        col += (13 * np.cos(6 * v) + grit * 3)[:, :, None]
        frame = ((X % 1.4) < 0.095) | ((Y % 3.5) < 0.155)
        col[frame] = [156, 159, 153]
        wall = col
    if facade and p["w"] > 1.65 and p["h"] > 2.4:
        blocks = rng.random((levels, bays))[idy, idx]
        pane = rng.normal(0, 8, (levels, bays))[idy, idx]
        half = 0.24 if arc else [0.285, 0.338, 0.34, 0.275, 0.305, 0.338, 0.28][seed]
        dx = np.abs(x)
        # Rounded voussoirs and layered reveals around recessed glass.
        if arc:
            top = np.sqrt((x * 0.94) ** 2 + np.minimum(y - 0.389, 0) ** 2) - half
            dist = np.maximum(top, y - 0.836)
            theta = np.arctan2(y - 0.389, x * 0.94)
            vous = (y < 0.389) & (dist < 0.085) & (dist > 0) & (np.cos(22 * theta) > 0.86)
            wall[vous] *= 0.83
        else:
            dist = np.maximum(dx - half, np.maximum(0.205 - y, y - 0.813))
        band = np.broadcast_to((y < 0.055) | (y > 0.968), (h, w))
        wall[band] *= 0.88
        light = np.broadcast_to((y > 0.055) & (y < 0.08), (h, w))
        wall[light] += 10
        drip = np.exp(-(((dx - half) * 21) ** 2)) * np.where(y > 0.85, np.exp(-8 * (y - 0.85)), 0)
        wall -= drip[:, :, None] * 22
        trim = (dist >= 0) & (dist < 0.058)
        wall[trim] = np.minimum(233, wall[trim] * 1.095 + 5)
        reveal = (dist >= -0.022) & (dist < 0.014)
        wall[reveal] *= 0.55
        glass = dist < -0.021
        light = 14 * np.cos((x + 0.35) * 2.2) + 12 * (1 - y) + pane + grit * 2.1
        light += np.where(blocks > 0.78, 22.0, 0.0)
        light -= np.where(blocks < 0.18, 13.0, 0.0)
        cold = np.array([36, 46, 47] if arc else [49, 63, 71], dtype="f")
        color = cold + light[:, :, None]
        color += np.where((blocks > 0.87)[:, :, None], [18, 7, -4], [0, 0, 0])
        # Thin muntins, set-back shading, horizontal and vertical glass reflections.
        bars = (dx < 0.011) | (np.abs(y - 0.414) < 0.014) | (np.abs(y - 0.619) < 0.009)
        if not arc:
            bars = bars | (np.abs(dx - half * 0.52) < 0.008)
        color[bars] = wall[bars] * 0.63
        color[(dist < -0.022) & (dist > -0.05)] *= 0.62
        wall[glass] = color[glass]
        sill = (dx < half + 0.08) & (y > 0.828) & (y < 0.879)
        wall[sill] += 21
        wall[(dx < half + 0.08) & (y >= 0.879) & (y < 0.917)] *= 0.67
    if entrance:
        # Between the seven portico piers place six recessed timber bays.
        # The upper galleries follow the portico spacing as well.
        dx = (u - 0.5) * p["w"] - 0.09
        z = p["base"] + (1 - v) * p["h"]
        inside = (np.abs(dx) < 9.85) & (z > 55.8)
        step = 19.0 / 6
        pane = np.abs((dx + 3 * step) % step - 0.5 * step)
        opening = (pane < 1.13) & inside
        stone = colour_field(im, p, w, h)
        stone += variation[:, :, None] * 0.76
        wall[inside] = stone[inside] * 0.78
        edge = (pane < 1.29) & (z < 63.7) & inside
        wall[edge] = [103, 91, 81]
        wall[opening & (z < 63.45)] = [43, 48, 45]
        jamb = (pane > 0.91) | (pane < 0.068) | (np.abs(z - 60.24) < 0.14) | (np.abs(z - 62.98) < 0.09)
        wall[opening & jamb & (z < 63.45)] = [64, 47, 36]
        cross = (np.abs(pane - 0.485) < 0.039) | (np.abs(z - 61.7) < 0.044) | (np.abs(z - 59.22) < 0.05)
        wall[opening & cross & (z < 63.45)] = [120, 106, 82]
        wall[opening & (z < 57.7)] = [85, 56, 41]
        wall[opening & (z < 57.5) & (pane < 0.86) & (pane > 0.17) & (z > 56.51)] = [60, 42, 30]
        wall[opening & (pane < 0.17) & (z > 57.5) & (z < 58.10)] = [172, 135, 71]
        wall[opening & (z > 60.36) & (z < 62.95) & ~cross & ~jamb] = [55, 73, 76]
    wall *= exposure[:, :, None]
    return cv2.resize(np.clip(wall, 12, 244).astype("u1"), (width, height), interpolation=cv2.INTER_AREA)


def jpg(im, q):
    ok, buf = cv2.imencode(
        ".jpg", im[:, :, ::-1], [cv2.IMWRITE_JPEG_QUALITY, q, cv2.IMWRITE_JPEG_OPTIMIZE, 1]
    )
    assert ok
    return buf.tobytes()


def stone():
    """Small repeating limestone with varied blocks, fine pitting and mortar."""
    rng = np.random.default_rng(2180)
    y, x = np.mgrid[:512, :512]
    row = y // 64
    u = (x + 64 * (row % 2)) % 128
    v = y % 64
    colors = rng.normal(0, 6, (8, 4))[row, ((x + 64 * (row % 2)) // 128) % 4]
    field = 202 + colors + rng.normal(0, 6, (512, 512))
    for k in (2, 7, 23):
        noise = nd.gaussian_filter(rng.normal(size=(512, 512)), [k * 1.8, k], mode="wrap")
        field += noise * 3.6 / noise.std()
    field[(u < 2) | (v < 2)] -= 32
    field[(v == 2) | (u == 2)] += 12
    return jpg((field[:, :, None] + np.array([4, 1, -3])).clip(0, 255).astype("u1"), 87)


def bake(batches, d, path):
    rng = np.random.default_rng(3711)
    with np.load(path) as z:
        stats = json.loads(str(z["info"]))
        rows, groups, tree, ids = material_reference(batches, d, z)
        assert len(rows) == len(stats["panels"])
        textures = {}
        refs = {}
        ppm = {}
        for key, group in groups.items():
            weights = np.array([max(1, r["area"]) for r in group])
            refs[key] = np.average([r["reference"] for r in group], weights=weights, axis=0)
        # Prepare unwrapped surfaces. Flat caps retained on glazing or carved
        # geometry sample a constant fallback patch at the top left.
        for name in ("Windows", "Arcade", "Glass", "Marble"):
            uv = np.empty((len(batches[name].v), 2))
            uv[:] = [6 / SIZE, 6 / SIZE]
            batches[name].uv = uv
        for groupname in ("Windows", "Arcade"):
            sel = [
                p
                for p in rows
                if p["name"] != "Gate" and (p["name"] == "Windows") == (groupname == "Windows")
            ]
            grid, rate = pack(sel)
            ppm[groupname] = rate
            atlas = np.full((SIZE, SIZE, 3), [163, 159, 151], np.uint8)
            for i, x, y, w, h in grid:
                p = sel[i]
                name, k = p["name"], p["k"]
                img = z[f"{name}{k}"]
                tile = surface(p, img, w, h, rng)
                atlas[y - PAD : y + h + PAD, x - PAD : x + w + PAD] = cv2.copyMakeBorder(
                    tile, PAD, PAD, PAD, PAD, cv2.BORDER_REPLICATE
                )
                a = batches[name]
                y0, y1 = [y + h * (1 - (v[2] - p["base"]) / p["h"]) for v in a.v[k + 2 : k + 4]]
                a.uv[k : k + 4] = np.array([[x, y + h], [x + w, y + h], [x + w, y0], [x, y1]]) / SIZE
            textures[groupname] = jpg(atlas, 80 if groupname == "Arcade" else 63)
            print(
                "Baked",
                groupname,
                len(grid),
                "faces at",
                rate,
                "texels/m, bytes",
                len(textures[groupname]),
                flush=True,
            )
    textures["Stone"] = stone()
    for name in ("Limestone", "Plinth"):
        b = batches[name]
        vs = np.array(b.v)
        vkeys = ids[tree.query(vs[:, :2])[1]]
        tint = np.array([refs.get(k, [164, 160, 149]) for k in vkeys], dtype="f")
        gate = np.linalg.norm(vs[:, :2] - [-603.75, -498.36], axis=1) < 14
        # Gate neutral stone, retaining the cooler tone of the observed returns.
        tint[gate] = refs["1389860246"]
        tint = tint * 0.57 + np.array([184, 179, 168]) * 0.43
        if name == "Limestone":
            tint += 6
            tint[gate] += np.array([1.0, -1.0, -3.0])
        else:
            tint *= 0.78
        weather = 1 - 0.15 * np.exp(-np.maximum(vs[:, 2] - at(d["dtm"], vs[:, :2]), 0) / 2.1)
        b.stoneTint = np.clip((tint / 202) ** 2.15 * weather[:, None], 0.24, 1.0)
    audit = dict(
        method="LAS high-byte RGB, robust facade plane fitting and confidence-weighted color fields. Procedural infill for windows, stone joints, shading and missing areas.",
        source=stats["las"],
        projectedSamples=stats["projectedSamples"],
        voxelSizeM=0.125,
        panels=len(rows),
        panelsWithSamples=sum(int(r["count"] > 0) for r in rows),
        panelsWith20Samples=sum(int(r["count"] >= 20) for r in rows),
        sampledAreaFraction=round(
            sum(p["area"] * m[-1] for p, m in zip(rows, stats["panels"])) / sum(p["area"] for p in rows),
            5,
        ),
        buildingsWith20Samples=sum(int(any(r["count"] >= 20 for r in g)) for g in groups.values()),
        atlasSize=SIZE,
        texelsPerMeter=ppm,
        buildingReferenceSRGB={key: np.rint(c).astype(int).tolist() for key, c in refs.items()},
    )
    d["facadeRGB"] = audit
    d["wallTextures"] = textures
    print("Facade audit", {k: v for k, v in audit.items() if k != "buildingReferenceSRGB"}, flush=True)


def roof_normal():
    # Truncated sine profiles of concave and cover tiles. Smooth return to
    # neutral on the last few rows for the flat roof sampling coordinate.
    x, y = np.meshgrid(np.arange(512) / 512.0, np.arange(512) / 512.0)
    t = x * 16 * 2 * np.pi
    roll = 0.52 * np.sin(t) + 0.105 * np.sin(2 * t)
    overlap = 0.24 * np.exp(-((((y * 12) % 1 - 0.83) / 0.082) ** 2)) - 0.01
    n = np.stack([roll, overlap, np.ones_like(x)], axis=2)
    n /= np.linalg.norm(n, axis=2, keepdims=True)
    rgb = np.rint(127.5 + 127.5 * n).astype("u1")
    rgb[-14:] = [128, 128, 255]
    rgb[:4] = [128, 128, 255]
    return cv2.imencode(".png", rgb[:, :, ::-1])[1].tobytes()


def roof_axes(pos, norm):
    up = np.array([0.0, 1.0, 0.0])
    tangent = np.cross(up, norm)
    length = np.linalg.norm(tangent, axis=1)
    slope = length > 0.13
    tangent[~slope] = np.cross(np.array([0.0, 0.0, 1.0]), norm[~slope])
    tangent /= np.linalg.norm(tangent, axis=1, keepdims=True)
    uv = np.column_stack([(tangent * pos).sum(1), (np.cross(norm, tangent) * pos).sum(1)]) * (50.0 / 4.8)
    uv[~slope] = [0.5, 0.989]
    return uv.astype("<f4"), np.column_stack([tangent, np.ones(len(pos))]).astype("<f4")
