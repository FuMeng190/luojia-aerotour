"""Architectural meshes in local EN metres with absolute heights, CCW front faces."""

from math import sin, cos, pi
from collections import defaultdict
import numpy as np
import mapbox_earcut
from shapely.geometry import Polygon
from shapely.geometry.polygon import orient
from whu_land import AREA, at, en, rings, POIS


class Batch:
    def __init__(self):
        self.v, self.f, self.uv = [], [], []

    def add(self, v, f, uv=None):
        v = np.asarray(v)
        if uv is None:
            uv = (v[:, :2] - [-700, 630]) / [1430, -1210]
        off = len(self.v)
        self.v.extend(v.tolist())
        self.f.extend((np.asarray(f) + off).tolist())
        self.uv.extend(np.asarray(uv).tolist())


batches = defaultdict(Batch)


def quad(mat, v, uv=None):
    batches[mat].add(v, [[0, 1, 2], [0, 2, 3]], uv)


def xyz(p, z):
    return [*p, z]


def local(c, a, x, y):
    return np.array([c[0] + x * cos(a) - y * sin(a), c[1] + x * sin(a) + y * cos(a)])


def rect(c, a, w, d):
    return np.array([local(c, a, x * w / 2, y * d / 2) for x, y in [(-1, -1), (1, -1), (1, 1), (-1, 1)]])


def flat(poly, h, mat, flip=False):
    rs = rings(orient(poly, 1))
    xy = np.concatenate(rs)
    faces = mapbox_earcut.triangulate_float64(xy, np.cumsum([len(r) for r in rs], dtype="u4")).reshape(
        -1, 3
    )
    batches[mat].add(np.column_stack((xy, np.full(len(xy), h))), faces[:, ::-1] if flip else faces)


def wall(poly, l, h, mat):
    for r in rings(orient(poly, 1)):
        for x, y in zip(r, np.roll(r, -1, axis=0)):
            n = max(1, round(np.linalg.norm(y - x) / 3.5))
            floors = (h - l) / 3.85
            quad(
                mat,
                [xyz(x, l), xyz(y, l), xyz(y, h), xyz(x, h)],
                [(0, floors), (n, floors), (n, 0), (0, 0)],
            )


def extrude(poly, l, h, mat, cap=None, base=False):
    wall(poly, l, h, mat)
    flat(poly, h, cap or mat)
    if base:
        flat(poly, l, mat, True)


def block(c, a, w, d, l, h, mat="Limestone", cap=None):
    extrude(Polygon(rect(c, a, w, d)), l, h, mat, cap, True)


def beam(p, q, r, mat="Ridge", n=6):
    p, q = np.array(p), np.array(q)
    u = (q - p) / np.linalg.norm(q - p)
    a = np.cross(u, [1, 0, 0] if abs(u[0]) < 0.85 else [0, 1, 0])
    a /= np.linalg.norm(a)
    b = np.cross(u, a)
    off = np.array([r * (cos(t) * a + sin(t) * b) for t in np.arange(n) * 2 * pi / n])
    fs = []
    for i in range(n):
        j = (i + 1) % n
        fs.extend([[i, j, n + j], [i, n + j, n + i]])
    for i in range(1, n - 1):
        fs.extend([[0, i + 1, i], [n, n + i, n + i + 1]])
    batches[mat].add(np.vstack([off + p, off + q]), fs)


def hip(c, a, w, d, z, rise, trim=True):
    """Flared hip, swept tips and raised ceramic ridge rolls. UV in geodetic plan."""
    if d > w:
        a += pi / 2
        d, w = w, d
    layers = []
    for t, s in [(0, 0), (0.42, 0.245), (0.76, 0.63), (1, 1)]:
        ring = []
        rr = rect(c, a, w - (d - 0.32) * t, d - (d - 0.32) * t)
        for p, q in zip(rr, np.roll(rr, -1, axis=0)):
            for i in (0, 0.16, 0.5, 0.84):
                ring.append(
                    xyz(p + (q - p) * i, z + s * rise + (0.145 * rise * (1 - t) ** 2 if i == 0 else 0))
                )
        layers.append(np.array(ring))
    first = layers[0]
    for i in range(len(first)):
        j = (i + 1) % len(first)
        for u, v in zip(layers, layers[1:]):
            quad("Roof", [u[i], u[j], v[j], v[i]])
            if trim and i % 4 == 0:
                beam(u[i], v[i], 0.145)
        delta = [0, 0, 0.38]
        quad("Tile", [first[i] - delta, first[j] - delta, first[j], first[i]])
        if trim:
            beam(first[i], first[j], 0.078, "Ridge", 4)
    flat(Polygon(layers[-1][::4, :2]), z + rise, "Tile")
    # close the underside down to a horizontal soffit
    for i in range(16):
        j = (i + 1) % 16
        p, q = first[i], first[j]
        quad("Tile", [xyz(p[:2], z - 0.42), xyz(q[:2], z - 0.42), q - delta, p - delta])
    flat(Polygon(first[::4, :2]), z - 0.42, "Tile", True)
    if trim:
        beam(
            xyz(local(c, a, -(w - d) / 2 - 0.5, 0), z + rise + 0.1),
            xyz(local(c, a, (w - d) / 2 + 0.5, 0), z + rise + 0.1),
            0.24,
        )


def portico(c, a, w, d, low, high, n):
    for x in np.linspace(-w / 2, w / 2, n):
        p = local(c, a, x, 0)
        block(p, a, 1.05, d, low, high - 0.4)
        block(p, a, 1.45, d + 0.3, low, low + 0.8, "Plinth")
        block(p, a, 1.5, d + 0.3, high - 1.05, high - 0.55)
    block(c, a, w + 2, d + 0.7, high - 0.56, high + 0.08)


def library(b):
    c, a = (-81.27, 261.18), 0.22
    p = b["poly"]
    extrude(p, b["low"], 64.8, "Arcade", "Roof")
    extrude(p.buffer(0.36, join_style=2), b["low"] - 0.25, 56.2, "Plinth")
    extrude(p.buffer(0.56, join_style=2), 64, 64.44, "Limestone", base=True)
    for y, w, d in [(-14, 42, 15.7), (12, 54, 15.2)]:
        hip(local(c, a, 0, y), a, w, d, 65, 4.55)
    block(c, a, 23, 22, 61, 71, "Arcade")
    hip(c, a, 28, 27, 70.7, 3.05)
    block(c, a, 18.8, 18.8, 72, 76.4, "Arcade")
    block(c, a, 20, 20, 75.55, 76.05)
    hip(c, a, 23, 23, 76.45, 6.15)
    for h, r in [(82.5, 0.85), (83, 0.5), (83.55, 0.23)]:
        beam(xyz(c, h), xyz(c, h + 0.6), r, "Gilt", 8)
    beam(xyz(c, 84.1), xyz(c, 85.1), 0.09, "Gilt")
    for x in [-15.4, 15.4]:
        q = local(c, a, x, -15.3)
        block(q, a, 8.4, 13, 55.4, 65.6, "Arcade")
        hip(q, a, 10.5, 15.3, 65.8, 3.6)
    portico(local(c, a, 0, -21.75), a, 19, 1.5, 56.1, 64.6, 7)
    for i in range(9):
        block(local(c, a, 0, -22.6 - i * 0.48), a, 18 + i * 0.24, 0.54, 53.5, 56.24 - 0.15 * i)
    hip(local(c, a, 0, -21.4), a, 22, 6, 64.9, 2.25)


def cloister(b, c, a):
    p = b["poly"]
    extrude(p, b["low"], 64.7, "Arcade", "Roof")
    extrude(p.buffer(0.36, join_style=2), 64, 64.45, "Limestone", base=True)
    outer, mid, inner = [rect(c, a, w, d) for w, d in [(35, 42), (23.2, 29.6), (11.6, 15)]]
    for i in range(4):
        j = (i + 1) % 4
        for x, y, h, k in [(outer, mid, 64.65, 69.55), (mid, inner, 69.55, 64.65)]:
            quad("Roof", [xyz(x[i], h), xyz(x[j], h), xyz(y[j], k), xyz(y[i], k)])
            beam(xyz(x[i], h), xyz(y[i], k), 0.14)
            beam(xyz(x[i], h), xyz(x[j], h), 0.2)
        beam(xyz(inner[i], 64.65), xyz(inner[j], 64.65), 0.2)
    rim = Polygon(outer, [inner])
    extrude(rim, 64.25, 64.6, "Tile", base=True)


def dorms(bs):
    a = 0.224
    for i, (x, y) in enumerate([(-143.3, 178.2), (-92.4, 188.5), (-39.7, 200.4), (13.9, 212.6)]):
        b = bs.pop(str(1389536028 + i))
        t = 0.089 if i == 0 else a
        c = (x, y)
        p = b["poly"]
        for off in [-6.65, 6.65]:
            p = p.difference(Polygon(rect(local(c, t, 0, off), t, 30.8, 7.4)))
        extrude(p, b["low"] - 2, 53.25, "Arcade", "Roof")
        extrude(p.buffer(0.23, join_style=2), 52.56, 53, "Limestone", base=True)
        r = rings(p)[0]
        for p0, p1 in zip(r, np.roll(r, -1, axis=0)):
            length = np.linalg.norm(p1 - p0)
            if length < 5 or (p0[1] + p1[1]) / 2 > y - 9:
                continue
            for frac in np.linspace(0.03, 0.97, max(2, round(length / 3.8) + 1)):
                block(p0 + (p1 - p0) * frac, t, 0.54, 0.73, b["low"] - 2, 52.77)
        for off in [-10.55, -2.88, 2.88, 10.55]:
            for h in [53.4, 54.02]:
                block(local(c, t, 0, off), t, 31.5, 0.19, h, h + 0.16, "Plinth")
            for dx in np.linspace(-15.5, 15.5, 15):
                block(local(c, t, dx, off), t, 0.19, 0.19, 53.21, 54.14)
        hip(local(c, t, 0, -14.2), t, 32.5, 5.9, 53.36, 1.5)
        for off in [-11, 11]:
            block(local(c, t, 0, off), t, 31, 0.3, 53.24, 53.95)
    for ident in ["1389536025", "1389536026", "1389536027"]:
        b = bs.pop(ident)
        c = np.array(b["poly"].centroid.coords[0])
        for side in [-1, 1]:
            block(local(c, a, side * 5.18, 0), a, 4.9, 9.3, 27, 55.7, "Arcade")
        # Barrel vault over stair, clear opening of 5.5 m.
        for u, v in zip(np.linspace(pi, 0, 17), np.linspace(pi, 0, 17)[1:]):
            x, y = 2.75 * cos(u), 2.75 * cos(v)
            h, k = 42.5 + 2.75 * sin(u), 42.5 + 2.75 * sin(v)
            p, q, r, s = [local(c, a, *xy) for xy in [(x, -4.65), (y, -4.65), (y, 4.65), (x, 4.65)]]
            quad("Limestone", [xyz(p, h), xyz(q, k), xyz(q, 55.7), xyz(p, 55.7)])
            quad("Limestone", [xyz(r, k), xyz(s, h), xyz(s, 55.7), xyz(r, 55.7)])
            quad("Plinth", [xyz(s, h), xyz(r, k), xyz(q, k), xyz(p, h)])
        for j in range(3):
            block(local(c, a, 0, -4.71), a, 5.54, 0.25, 46.2 + j * 3.8, 46.48 + j * 3.8, "Plinth")
            for off in [-1.24, 1.24]:
                block(local(c, a, off, -4.68), a, 1.9, 0.38, 46.45 + j * 3.8, 49.4 + j * 3.8, "Arcade")
        for j in range(55):
            block(local(c, a, 0, -7 + j * 0.64), a, 5.48, 0.65, 27, 31.4 + j * 0.396, "Plinth")
        block(c, a, 16, 10, 55.3, 55.78)
        hip(c, a, 17.6, 11.3, 56, 2.92)


def administration(b):
    c, a = (185, -50), 0.112
    extrude(b["poly"], b["low"], 50.4, "Arcade", "Roof")
    hip(local(c, a, 0, -17.9), a, 86, 15.2, 50.65, 4.2)
    for x in (-34.5, 34.5):
        p = local(c, a, x, -12)
        block(p, a, 14, 23, 42, 51.7, "Arcade")
        hip(p, a, 16.5, 26.6, 51.87, 4.5)
    q = local(c, a, 0, 6.2)
    block(q, a, 29, 31.7, 44, 59.52, "Arcade")
    block(q, a, 30, 32, 58.8, 59.36)
    portico(local(c, a, 0, 22), a, 24, 1.75, 43.4, 59.15, 9)
    hip(q, a, 33, 35.3, 59.8, 6.6)
    for i in range(14):
        block(local(c, a, 0, 23 + i * 0.53), a, 24 + i * 0.4, 0.55, 36, 44.2 - 0.31 * i)


def museum(b, d):
    # Warp only this roof along the measured slopes of the faceted museum.
    # Sample a 5 m constrained tessellation, keep overhang edge and wall vertices shared.
    from shapely.ops import triangulate
    from shapely.geometry import MultiPoint
    from scipy import ndimage as nd

    poly = b["poly"]
    core = poly.buffer(-5.5, join_style=2)
    extrude(core, b["low"], 28.5, "Glass")
    extrude(poly, 28.35, 29.6, "Glass", base=True)
    smooth = nd.median_filter(d["high"], size=5)

    def roof(p):
        # A short inset avoids mixing ground and parapet samples at the footprint edge.
        q = p + 0.094 * (np.array(poly.centroid.coords[0]) - p)
        return float(np.clip(at(smooth, [q])[0], 31.3, 47))

    samples = []
    for p, q in zip(rings(poly)[0], np.roll(rings(poly)[0], -1, axis=0)):
        line = np.linspace(p, q, 1 + int(np.ceil(np.linalg.norm(q - p) / 5)))
        for a, v in zip(line, line[1:]):
            h, k = roof(a), roof(v)
            samples.append(a)
            quad("Marble", [xyz(a, 29.51), xyz(v, 29.51), xyz(v, k), xyz(a, h)])
            beam(xyz(a, h), xyz(v, k), 0.17, "Limestone", 4)
    from shapely.geometry import Point

    inside = poly.buffer(-2.3)
    samples.extend(
        [
            [x, y]
            for x in range(-159, -105, 5)
            for y in range(-186, -90, 5)
            if inside.contains(Point(x, y))
        ]
    )
    for tri in triangulate(MultiPoint(samples)):
        piece = tri.intersection(poly)
        if piece.geom_type == "Polygon" and piece.area > 1.0e-4:
            pts = rings(orient(piece, 1))[0]
            idx = mapbox_earcut.triangulate_float64(pts, np.array([len(pts)], "u4"))
            batches["Roof"].add([xyz(pt, roof(pt)) for pt in pts], idx.reshape(-1, 3))
    for p in rings(core)[0]:
        q = 0.18 * np.array(poly.centroid.coords[0]) + 0.82 * p
        beam(xyz(q, b["low"]), xyz(p, 29.5), 1.1, "Limestone", 6)


def gym(b):
    c, a = (-269.6, 44.5), 0.126
    extrude(b["poly"], b["low"], 31.48, "Arcade", "Roof")
    profile = [(14.25 * sin(t), 31.48 + 8 * cos(t)) for t in np.linspace(-pi / 2, pi / 2, 23)]
    for (x, h), (y, k) in zip(profile, profile[1:]):
        p, q, r, s = [local(c, a, *xy) for xy in [(x, -21), (y, -21), (y, 21), (x, 21)]]
        quad("Roof", [xyz(p, h), xyz(q, k), xyz(r, k), xyz(s, h)])
        for i, j, l, m in [(p, q, h, k), (r, s, k, h)]:
            quad("Limestone", [xyz(i, 31.42), xyz(j, 31.42), xyz(j, m), xyz(i, l)])
            beam(xyz(i, l), xyz(j, m), 0.19)
    for x in [-12.6, 12.6]:
        for y in [-20, 20]:
            q = local(c, a, x, y)
            block(q, a, 11.5, 10.5, 21, 33.2, "Arcade")
            hip(q, a, 12.6, 11.9, 33.4, 3.35)
    portico(local(c, a, 0, -21.45), a, 12, 1.55, 21.5, 31.45, 5)


def science(b):
    c, a = (149, 241), 0.142
    extrude(b["poly"], b["low"], 48.22, "Arcade", "Roof")
    for side in [-1, 1]:
        for y in [0, 25]:
            hip(local(c, a, side * 42, y), a, 44, 21.3, 48.4, 5.15)
    block(c, a, 34, 34, 44.2, 52.2, "Arcade", "Roof")
    portico(local(c, a, 0, -17), a, 20, 1.55, 41.25, 52, 7)
    beam(xyz(c, 52.21), xyz(c, 54.8), 11.6, "Limestone", 24)
    for i in range(24):
        for j in range(7):

            def pos(k, l):
                t = k * pi / 12
                u = l * 1.52 / 7
                return xyz(
                    local(c, a, 11.6 * cos(u) * cos(t), 11.6 * cos(u) * sin(t)), 54.8 + 5.6 * sin(u)
                )

            quad("Marble", [pos(i, j), pos(i + 1, j), pos(i + 1, j + 1), pos(i, j + 1)])
    beam(xyz(c, 59.9), xyz(c, 60.6), 0.72, "Gilt", 12)


def gate():
    c = en(next(p for p in POIS if p["id"] == "gate"))[:2]
    a = -0.875
    for x in [-6.65, -3.45, 3.45, 6.65]:
        q = local(c, a, x, 0)
        z = 21.03 if abs(x) < 4 else 19.1
        block(q, a, 1.5, 1.86, 11.02, 12.14, "Plinth")
        block(q, a, 1.22, 1.55, 12.14, 12.49)
        block(q, a, 0.84, 0.88, 12.49, z)
        for lower in [12.5, z - 1.5, z - 0.47]:
            block(q, a, 1.12, 1.18, lower, lower + 0.21)
        for i, w in enumerate([1.32, 0.98, 0.75, 0.53, 0.29]):
            block(q, a, w, w, z + i * 0.16, z + (i + 1) * 0.16)
        for s in [-1, 1]:
            beam(
                xyz(local(q, a, 0, s * 0.465), 13.15),
                xyz(local(q, a, 0, s * 0.465), z - 1.72),
                0.054,
                "Plinth",
                4,
            )
    for x, z, w in [(0, 21.41, 7.75), (-5.05, 18.57, 4.7), (5.05, 18.57, 4.7)]:
        q = local(c, a, x, 0)
        block(q, a, w, 0.58, z - 2.14, z - 0.1)
        for t, ww in [
            (-3.07, 0.03),
            (-2.23, 0.36),
            (-1.95, 0.11),
            (-0.35, 0.24),
            (-0.12, 0.56),
            (0.14, 0.35),
        ]:
            block(q, a, w + ww, 0.94 + ww * 0.5, z + t, z + t + 0.17)
        for dx in np.linspace(-w * 0.39, w * 0.39, 7):
            block(local(q, a, dx, 0), a, 0.18, 0.5, z - 2.95, z - 2.15)
        if x == 0:
            for side, mat in [(-1, "Paifang"), (1, "Motto")]:
                p, r = [local(q, a, t * side, 0.304 * side) for t in (2.97, -2.97)]
                quad(
                    mat,
                    [xyz(p, z - 1.85), xyz(r, z - 1.85), xyz(r, z - 0.45), xyz(p, z - 0.45)],
                    [(0, 1), (1, 1), (1, 0), (0, 0)],
                )
    for side in (-1, 1):
        q = local(c, a, side * 5.055, 0)
        # Relief panels and stepped mouldings on the short spans.
        for w, d, h0, h1, mat in [
            (2.48, 0.605, 16.74, 18.05, "Plinth"),
            (2.33, 0.642, 16.82, 17.97, "Limestone"),
        ]:
            block(q, a, w, d, h0, h1, mat)
        for i in [-1, 0, 1]:
            u = local(q, a, i * 0.64, -0.334)
            block(u, a, 0.42, 0.04, 17.17, 17.62, "Plinth")
            block(u, a, 0.36, 0.07, 17.2, 17.59)
        for x in (-1.6, 1.6):
            u = local(q, a, x, 0)
            for h in (12.75, 13.04):
                block(u, a, 1.03, 1.21, h, h + 0.12)
    plaza = rect(c, a, 19.8, 15.2)
    wall(Polygon(plaza), 10.45, 11.8, "Plinth")
    quad("Paving", [xyz(pt, 11.8) for pt in plaza], [(0, 15), (20, 15), (20, 0), (0, 0)])
    for i in range(3):
        block(c, a, 16.9 - i * 0.34, 4 - i * 0.45, 11.16 + i * 0.23, 11.4 + i * 0.23, "Plinth")


def shore(d):
    lake = d["extras"]["1289033500"]
    h = d["water_z"]
    flat(lake, h, "Lake")
    for k in ["1485837535", "1485837536", "1485837537"]:
        way = d["extras"][k]
        for path in list(way.geoms) if hasattr(way, "geoms") else [way]:
            deck = path.buffer(0.91, cap_style=2, join_style=2).intersection(AREA)
            for poly in list(deck.geoms) if hasattr(deck, "geoms") else [deck]:
                extrude(poly, h + 0.57, h + 0.94, "Plinth", "Limestone", True)
            for t in np.arange(1, path.length - 1, 4.5):
                p = np.asarray(path.interpolate(t).coords[0])
                if AREA.buffer(-0.35).contains(path.interpolate(t)):
                    block(p, 0, 0.55, 0.55, h - 2, h + 0.58, "Plinth")
    foot = d["extras"]["1485837539"]
    path = foot.buffer(2.2, join_style=2).intersection(AREA)
    extrude(path, h - 1.8, h + 1.47, "Plinth", "Roof")
    for p in [(584, 601.2), (590, 607.1)]:
        block(p, 0.77, 0.83, 0.83, 7.5, 13.25, "Plinth")
        block(p, 0.77, 1.09, 1.09, 13.25, 13.54)


def architecture(d):
    bs = d["buildings"].copy()
    gate()
    bs.pop("1389860246")
    shore(d)
    library(bs.pop("103753737"))
    administration(bs.pop("103753740"))
    museum(bs.pop("103752732"), d)
    for k in ("1492683408", "1492683409"):
        b = bs.pop(k)
        extrude(b["poly"], min(b["low"], 35), 44.78, "Plinth", "Limestone")
    gym(bs.pop("103753734"))
    science(bs.pop("1444076093"))
    dorms(bs)
    cloister(bs.pop("255651925"), (-149.6, 223.5), 0.096)
    cloister(bs.pop("103940629"), (6, 257.6), 0.216)
    for k in ("1383419887", "1383419888"):
        b = bs.pop(k)
        extrude(b["poly"], b["low"], 50.3, "Arcade", "Roof")
        hip(b["poly"].centroid.coords[0], 0.112, 16.5, 24.45, 50.55, 4.72)
    for k, b in bs.items():
        p, l, h = b["poly"], b["low"], b["roof"]
        mat = "Arcade" if k == "103752743" else ("Marble" if p.area < 94 else "Windows")
        wall(p, l, h, mat)
        if p.area <= 112:
            flat(p, h, "Roof")
        else:
            e = p.buffer(0.68 if k == "103752743" else 0.27, join_style=2, mitre_limit=1.4).intersection(
                AREA
            )
            if e.geom_type == "Polygon":
                wall(e, h - 0.43, h + 0.08, "Limestone")
                flat(e, h + 0.08, "Roof")
                # Soffit ring, leaving the building interior clear.
                ledge = e.difference(p)
                for sliver in list(ledge.geoms) if hasattr(ledge, "geoms") else [ledge]:
                    if sliver.geom_type == "Polygon" and sliver.area > 0.01:
                        flat(sliver, h - 0.43, "Plinth", True)
            else:
                flat(p, h, "Roof")


def terrain(d):
    x, y = np.meshgrid(np.arange(-700, 731, 5), np.arange(-580, 631, 5))
    xy = np.column_stack((x.ravel(), y.ravel()))
    v = np.column_stack((xy, at(d["dtm"], xy)))
    ids = np.arange(len(xy)).reshape(x.shape)
    a, b, c, e = [m.ravel() for m in (ids[:-1, :-1], ids[:-1, 1:], ids[1:, 1:], ids[1:, :-1])]
    batches["Terrain"].add(v, np.vstack([np.column_stack((a, b, c)), np.column_stack((a, c, e))]))
    contour = np.r_[ids[0, :-1], ids[:-1, -1], ids[-1, :0:-1], ids[:0:-1, 0]]
    for p, q in zip(v[contour], np.roll(v[contour], -1, axis=0)):
        quad("Strata", [xyz(p[:2], 2), xyz(q[:2], 2), q, p])
    flat(AREA, 2, "Strata", True)


def forest(d):
    import cv2
    from scipy import ndimage as nd
    from whu_land import MOD

    rng = np.random.default_rng(426)
    h = d["high"]
    # Gridded structural returns, filtered by hue, local relief and footprint setbacks.
    rgb = cv2.imread(str(MOD / "whu_core_ortho.jpg"))[::-1]
    b, g, r = cv2.resize(rgb, (1430, 1210), interpolation=cv2.INTER_AREA).astype("f").transpose(2, 0, 1)
    green = (g > b + 2) & (g > 0.79 * r) & (g < 153) & (b < 138)
    vegetation = nd.uniform_filter(green.astype("f"), size=5)
    rel = nd.gaussian_filter(h - d["dtm"], 1.33)
    gap = nd.gaussian_filter(h - d["lo"], 1.48)
    forbid = nd.maximum_filter(d["solid"], size=7) | d["water"] | d["court"]
    xx, yy = np.meshgrid(np.arange(-692, 722, 9.65), np.arange(-572, 622, 8.35))
    xx[1::2] += 4.825
    xy = np.column_stack((xx.ravel(), yy.ravel())) + rng.uniform(-2.45, 2.45, (xx.size, 2))
    valid = (
        (at(rel, xy) > 5.15) & (at(vegetation, xy) > 0.415) & (at(gap, xy) > 1.35) & ~at(forbid, xy, 0)
    )
    xy = xy[valid]
    xy = xy[np.all((xy > [-692, -572]) & (xy < [722, 622]), axis=1)]
    gate = np.array([-604, -498])
    road = xy - gate
    lane = road @ np.array([0.641, -0.768])
    along = road @ np.array([0.768, 0.641])
    xy = xy[~((abs(lane) < 8) & (abs(along) < 70)) & (np.linalg.norm(xy - gate, axis=1) > 11)]
    # Sample directly at the two vegetation POIs where the height return is a crown.
    keypoints = np.array([en(p)[:2] for p in POIS if p["id"] in ("sakura", "laozhaishe")])
    for q in keypoints:
        xy = xy[np.linalg.norm(xy - q, axis=1) > 5.8]
    xy = np.vstack([xy, keypoints])
    top = at(nd.gaussian_filter(h, 1.2), xy)
    top[-2:] = at(nd.gaussian_filter(h, 1.25), keypoints)
    bottom = at(d["dtm"], xy)
    print("Tree candidates", len(xy), flush=True)
    n = len(xy)
    height = np.clip(top - bottom, 4, 24)
    top = bottom + height
    radius = np.clip(height * 0.36 + 1.92, 2.35, 6.56) * rng.uniform(0.8, 1.12, n)
    depth = height * rng.uniform(0.51, 0.85, n)
    from whu_foliage import build

    d["detailedTrees"] = build(batches, rng, xy, height, top, bottom, radius, depth, (r, g, b))
    return n
