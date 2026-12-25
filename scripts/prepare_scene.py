"""Build a calibrated WebGL .splat from contiguous spatial blocks of the NJU PLY."""
from concurrent.futures import ThreadPoolExecutor
import json
import re

import numpy as np
from plyfile import PlyData
from scipy.ndimage import gaussian_filter
from scipy.spatial.transform import Rotation
from scipy.special import expit

from assets import ROOT, CACHE, IDS, digest, fetch, save

REPO = "mofashaoye/3dgs"
REV = "b4caf3d5a8e5fffd8df3acfffc8fc05c8bb59d91"
SOURCE = f"https://huggingface.co/datasets/{REPO}/resolve/{REV}/nju_xianlincampus.ply"
# Spatially ordered vertex stream. Fetch a connected campus district only.
BLOCK, STOP = 4_000_000, 276_000_000
SHA = "e48e6c158e5fee5593601ae2003c1b49c2cd23646561d5bf0954376a29f316c2"
OUT = ROOT / "public/models"
DT = np.dtype([("pos", "<f4", 3), ("scale", "<f4", 3), ("rgba", "u1", 4), ("quat", "u1", 4)])
UP = np.array([0., 1., 0.])


def extract():
    def get(start):
        return fetch("nju/" + str(start), SOURCE, interval=(start, start+BLOCK-1))

    with ThreadPoolExecutor(6) as pool:
        chunks = list(pool.map(get, range(0, STOP, BLOCK)))
    path = CACHE / "nju_district.ply"
    with chunks[0].open("rb") as f:
        head = f.read(4096).split(b"end_header\n")[0] + b"end_header\n"
    n = (STOP - len(head)) // 248
    assert head.count(b"property float ") == 62 and b"element vertex 6082612" in head
    with path.open("wb") as dst:
        dst.write(re.sub(rb"element vertex \d+", f"element vertex {n}".encode(), head))
        for i, file in enumerate(chunks):
            with file.open("rb") as src:
                if i == 0:
                    src.seek(len(head))
                dst.write(src.read(BLOCK - ((STOP - len(head)) % 248) if i == len(chunks)-1 else BLOCK))
    if SHA and digest(path) != SHA:
        raise ValueError("Campus extract checksum mismatch")
    return path


def ground(points):
    # The source uses a nearly vertical Y axis. Use the outer horizontal layer and
    # restrict normals to within 15 degrees of Y to avoid selecting a facade.
    rng = np.random.default_rng(810)
    lo, hi = np.quantile(points[:, 1], [.05, .95])
    y = points[:, 1]
    # The ground has broader horizontal support than individual rooftops.
    bands = [points[y < lo + .17*(hi-lo)], points[y > hi - .17*(hi-lo)]]
    def coverage(p):
        return len(np.unique(np.floor(p[:, [0, 2]] * 8), axis=0))
    sign = 1 if coverage(bands[0]) > coverage(bands[1]) else -1
    band = bands[0 if sign == 1 else 1]
    sample = band[rng.choice(len(band), 12000)]
    eps = .03 * (hi-lo)
    best = -1
    for a, b, c in sample[:3600].reshape(-1, 3, 3):
        normal = np.cross(b-a, c-a)
        normal /= max(1e-12, np.linalg.norm(normal))
        if abs(normal[1]) < .966:
            continue
        score = (np.abs(sample @ normal - a @ normal) < eps).sum()
        if score > best:
            best, n, center = score, normal, a
    if best < 500:
        raise ValueError("No well supported ground plane")
    for _ in range(4):
        inliers = band[np.abs(band @ n - center @ n) < eps]
        center = inliers.mean(axis=0)
        n = np.linalg.eigh(np.cov(inliers.T))[1][:, 0]
    if n[1] * sign < 0:
        n = -n
    return n, center, len(inliers), eps


def anchors(s):
    p = s["pos"].astype(float)
    x, y, z = p.T
    r, g, b, a = s["rgba"].astype(float).T
    xmin, _, zmin = p.min(axis=0)
    xmax, _, zmax = p.max(axis=0)
    edges = [np.linspace(xmin, xmax, 181), np.linspace(zmin, zmax, 181)]
    cx, cz = [(axis[:-1] + axis[1:])/2 for axis in edges]
    xx, zz = np.meshgrid(cx, cz, indexing="ij")
    # Prefer bright roof surfaces to tree crowns or roads. Density and spatial
    # support in a wider neighborhood reject isolated points and empty margins.
    roof = (y > np.quantile(y, .61)) & (r+b > 2*g-16) & (r+b > 190) & (a > 95)
    def density(w, sigma):
        return gaussian_filter(np.histogram2d(x, z, bins=edges, weights=w)[0], sigma, mode="constant")
    support = density(a/255, 10)
    footprint = np.histogram2d(x, z, bins=edges, weights=(a > 64).astype(float))[0]
    occupancy = gaussian_filter((footprint >= 1).astype(float), 12, mode="constant")
    score = np.sqrt(density(roof.astype(float), 4) * support) * occupancy**6
    score[occupancy < .80] = 0
    score[(np.minimum(xx-xmin, xmax-xx) < 2.5) | (np.minimum(zz-zmin, zmax-zz) < 2.5)] = 0
    score[density(roof.astype(float), 1.5) < .15] = 0
    score[support < .28 * support.max()] = 0
    items = []
    for idx, key in enumerate(IDS):
        i = np.unravel_index(score.argmax(), score.shape)
        if score[i] <= 0:
            raise ValueError("Insufficient supported anchors")
        dist = np.hypot(x-xx[i], z-zz[i])
        local = (dist < .68) & roof
        level = np.quantile(y[local], .64)
        nearest = np.argmin(np.where(local, dist**2 + (y-level)**2, np.inf))
        pt = p[nearest]
        radius = round(1.78 + .10*(idx % 3), 3)
        height = round(max(1.95, float(np.quantile(y[dist < 2.2], .998)-pt[1])+.44) + .08*(idx % 2), 4)
        items.append(dict(id=key, scenePos=pt.tolist(), orbitRadius=radius, orbitHeight=height,
                          lookAtOffset=[0, -.06, 0], nearbyGaussians=int((dist < .8).sum())))
        sep = np.hypot(xx-pt[0], zz-pt[2])
        score *= np.minimum(1., np.maximum(0., (sep-2.85)/2.5))
    return items


def build(path):
    v = PlyData.read(path)["vertex"].data
    def fields(names):
        return np.column_stack([v[k] for k in names]).astype(np.float64)
    def vec(prefix, n=3):
        return fields([prefix + str(i) for i in range(n)])
    xyz, scale, rot, dc = fields("xyz"), vec("scale_"), vec("rot_", 4), vec("f_dc_")
    opacity = expit(v["opacity"].astype(float))
    finite = np.isfinite(np.c_[xyz, scale, rot, dc, opacity]).all(axis=1)
    finite &= (np.linalg.norm(rot, axis=1) > 1e-7) & (np.max(abs(scale), axis=1) < 30)
    low, high = np.quantile(xyz[finite], [.02, .98], axis=0)
    valid = finite & ((xyz >= low) & (xyz <= high)).all(axis=1)
    scale = np.exp(scale)
    normal, center, count, tol = ground(xyz[valid & (opacity > .45)])
    # Profile only the crop along an oblique height axis, retaining the lower
    # canal in the middle. No shear is applied to the rendered geometry.
    normal, center, count, tol = ground(xyz[valid & (opacity > .45)])
    leveled = xyz.copy()
    leveled[:, 1] = (xyz-center) @ normal + .17 * (xyz[:, 0] - center[0])
    low, high = np.quantile(leveled[finite], [.02, .98], axis=0)
    valid = finite & ((leveled >= low) & (leveled <= high)).all(axis=1)
    # Importance approximates opacity times projected footprint, with a cap
    # for very broad, low-frequency splats. Stable sort makes ties reproducible.
    axes = np.sort(scale[valid], axis=1)
    area = axes[:, 1] * axes[:, 2]
    imp = opacity[valid] * np.minimum(area, np.quantile(area, .94))**.42
    idx = np.flatnonzero(valid)[np.argsort(-imp, kind="stable")]
    if len(v) > 800000:
        idx = idx[:600000]
    # Shortest arc levels the ground. Set a fixed azimuth along the campus grid.
    axis = np.cross(normal, UP)
    level = Rotation.from_quat([*axis, 1 + normal[1]]) if normal[1] > -.999999 else Rotation.from_rotvec([np.pi, 0, 0])
    align = Rotation.from_rotvec([0., -.316, 0.]) * level
    p = align.apply(xyz[idx] - center)
    offset = (p.min(axis=0)+p.max(axis=0))/2
    offset[1] = 0
    factor = 20 / np.ptp(p, axis=0).max()
    s = np.zeros(len(idx), DT)
    s["pos"] = (p - offset)*factor
    s["scale"] = scale[idx]*factor
    s["rgba"][:, :3] = np.clip(np.rint((.5 + .28209479177387814 * dc[idx])*255), 0, 255)
    s["rgba"][:, 3] = np.rint(opacity[idx]*255)
    q = (align * Rotation.from_quat(rot[idx][:, [1, 2, 3, 0]])).as_quat()[:, [3, 0, 1, 2]]
    s["quat"] = np.clip(np.rint(128 + 128*q), 0, 255)
    file = OUT / "scene.splat"
    s.tofile(file)
    assert file.stat().st_size == 32*len(s) and 15e6 <= file.stat().st_size <= 80e6
    p = s["pos"].astype(float)
    lo, hi = p.min(axis=0), p.max(axis=0)
    middle = (lo + hi) / 2
    spots = anchors(s)
    target = np.mean([item["scenePos"] for item in spots], axis=0)
    result = dict(file=file.name, url="/models/"+file.name, format="splat", gaussianCount=len(s),
                  sizeBytes=file.stat().st_size, sha256=digest(file), cameraUp=UP.tolist(),
                  bounds=dict(min=lo.tolist(), max=hi.tolist(), center=middle.tolist(),
                              radius=float(np.linalg.norm(hi-lo)/2)),
                  initialView=dict(pos=(target+[.5, 5.2, 3.4]).tolist(), lookAt=target.tolist(), fov=50),
                  anchors=spots, isWHU=False,
                  source=dict(title="南京大学仙林校区局部 · 教学替代场景", repo=REPO, revision=REV,
                              url=SOURCE, license="MIT", sourceVertices=6082612,
                              sourceRange=[0, STOP-1], extractSha256=digest(path)),
                  preprocessing=dict(inputCount=len(v), quantiles=[.02, .98], clipMin=low.tolist(),
                         clipMax=high.tolist(), afterCrop=int(valid.sum()), groundNormal=normal.tolist(),
                         groundPoint=center.tolist(), clipSlopeX=.17, inliers=count, tolerance=tol, scale=factor,
                         rotation=align.as_matrix().tolist(), offset=offset.tolist()))
    save(OUT / "manifest.json", result)
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    build(extract())
