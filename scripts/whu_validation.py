"""Independent byte-level GLB checks and downward surface intersections in Three.js coordinates."""

import hashlib
import json
import struct
import numpy as np
from whu_land import MOD, POIS, ORIGIN, wgs84_to_gk114

# Optional camera focuses at mapped structures. No source POI or mesh is translated.
FOCUS = {
    "songqing": (-269.6, 44.5, "103753734"),
    "lixuelou": (149, 241, "1444076093"),
    "laozhaishe": (-39.7, 186.2, "1389536030"),
}


def read(path):
    buf = path.read_bytes()
    magic, version, size, n, tag = struct.unpack_from("<4sIII4s", buf)
    assert (magic, version, size, tag) == (b"glTF", 2, len(buf), b"JSON")
    doc = json.loads(buf[20 : 20 + n])
    length, chunk = struct.unpack_from("<I4s", buf, 20 + n)
    assert length == len(buf) - 28 - n and chunk == b"BIN\0"

    def view(i):
        v = doc["bufferViews"][i]
        start = 28 + n + v["byteOffset"]
        return memoryview(buf)[start : start + v["byteLength"]]

    def array(i):
        a = doc["accessors"][i]
        if a["componentType"] == 5120:
            assert a["normalized"] and doc["bufferViews"][a["bufferView"]]["byteStride"] == 4
            return np.frombuffer(view(a["bufferView"]), "i1").reshape(-1, 4)[:, :3].astype("f") / 127.0
        dt = {5126: "<f4", 5121: "u1", 5123: "<u2", 5125: "<u4"}[a["componentType"]]
        z = np.frombuffer(view(a["bufferView"]), dt).reshape(a["count"], -1)
        assert np.isfinite(z).all()
        return z

    original = (MOD / "whu_core_ortho.jpg").read_bytes()
    assert view(doc["images"][0]["bufferView"]) == original
    anchors, meshes = {}, {}
    for i in doc["scenes"][0]["nodes"]:
        node = doc["nodes"][i]
        name = node["name"]
        assert not set(node) & {"matrix", "scale", "rotation", "children"}
        if "mesh" not in node:
            anchors[name[4:]] = np.array(node["translation"])
            continue
        assert "translation" not in node
        primitive = doc["meshes"][node["mesh"]]["primitives"][0]
        a = {k: array(v) for k, v in primitive["attributes"].items()}
        p = a["POSITION"].astype("f8")
        f = array(primitive["indices"]).reshape(-1, 3).astype("i4")
        assert f.min() >= 0 and f.max() < len(p)
        assert np.max(abs(np.linalg.norm(a["NORMAL"], axis=1) - 1)) < 0.007, name
        if name in ("Terrain", "Roof"):
            uv = (p[:, [0, 2]] * 50 + [700, 630]) / [1430, 1210]
            assert np.max(abs(uv - a["TEXCOORD_0"])) < 2e-6
        if name == "Terrain":
            expect = np.arange(287 * 243).reshape(243, 287)
            corner = expect[:-1, :-1].ravel()
            assert np.array_equal(
                f, np.vstack([corner[:, None] + [0, 1, 288], corner[:, None] + [0, 288, 287]])
            )
            x, z = np.meshgrid(np.arange(-700, 731, 5), -np.arange(-580, 631, 5))
            assert np.max(abs(p[:, [0, 2]] * 50 - np.c_[x.ravel(), z.ravel()])) < 0.0001
            assert (a["NORMAL"][:, 1] > 0).all()
        meshes[name] = (p, f)
    return meshes, anchors, hashlib.sha256(buf).hexdigest(), hashlib.sha256(original).hexdigest()


def intersections(meshes, queries):
    hits = {k: [] for k in queries}
    for name, (v, f) in meshes.items():
        t = v[f]
        # GLTFLoader tests both sides of the foliage material, and front faces elsewhere.
        p, q, r = t[:, 0], t[:, 1], t[:, 2]
        u = q - p
        w = r - p
        den = u[:, 2] * w[:, 0] - u[:, 0] * w[:, 2]
        up = (abs(den) if name == "Canopy" else den) > 1e-12
        x0, x1 = t[:, :, 0].min(1), t[:, :, 0].max(1)
        z0, z1 = t[:, :, 2].min(1), t[:, :, 2].max(1)
        for key, (x, z) in queries.items():
            ix = np.where(up & (x0 <= x) & (x1 >= x) & (z0 <= z) & (z1 >= z))[0]
            for j in ix:
                a, b = x - p[j, 0], z - p[j, 2]
                s = (b * w[j, 0] - a * w[j, 2]) / den[j]
                l = (a * u[j, 2] - b * u[j, 0]) / den[j]
                if min(s, l, 1 - s - l) >= -1e-7:
                    hits[key].append((p[j, 1] + s * u[j, 1] + l * w[j, 1], name))
    return hits


def validate(path, d):
    meshes, anchors, sha, imgsha = read(path)
    ntri = sum(len(f) for p, f in meshes.values())
    assert 300000 <= ntri <= 600000 and 15e6 <= path.stat().st_size <= 35e6
    pos = np.concatenate([p for p, f in meshes.values()])
    lo, hi = pos.min(0), pos.max(0)
    center = (lo + hi) / 2
    assert np.allclose([lo[0], hi[0], lo[2], hi[2]], [-14, 14.6, -12.6, 11.6], atol=1.0e-6, rtol=0)
    queries = {p["id"]: np.array(p["scenePos"])[[0, 2]] for p in POIS}
    assert anchors.keys() == queries.keys() and len(queries) == 10
    queries.update({k + "_building": (e / 50, -n / 50) for k, (e, n, _) in FOCUS.items()})
    hits = intersections(meshes, queries)
    out = []
    for p in POIS:
        k = p["id"]
        a = anchors[k]
        src = np.array(p["scenePos"])
        error = float(np.linalg.norm(a - src) * 50)
        gk = wgs84_to_gk114(p["lat"], p["lng"]) - ORIGIN
        proj = np.array([gk[0], p["measuredRoofElevation"] - 20, -gk[1]])
        reg = float(np.linalg.norm(proj - a * 50))
        assert max(reg, error) < 1 and any(m == "Terrain" for h, m in hits[k])
        y, mat = max(hits[k])
        x, _, z = a
        ground = max(h for h, m in hits[k] if m == "Terrain")
        entry = dict(
            id=k,
            name=p["name"],
            node="POI_" + k,
            scenePos=a.tolist(),
            worldErrorM=error,
            geodeticRoundTripM=reg,
            surfaceScenePos=[x, y, z],
            labelScenePos=[x, y + 0.006, z],
            surfaceMesh=mat,
            terrainScenePos=[x, ground, z],
            sourceMinusSurfaceM=round((a[1] - y) * 50, 5),
        )
        if k in FOCUS:
            xx, zz = queries[k + "_building"]
            yy, kind = max(hits[k + "_building"])
            entry["mappedBuilding"] = dict(
                osmWay=FOCUS[k][2],
                surfaceScenePos=[xx, yy, zz],
                labelScenePos=[xx, yy + 0.006, zz],
                surfaceMesh=kind,
                horizontalShiftM=round(50 * np.hypot(x - xx, z - zz), 3),
            )
        print(k, "source height minus hit (m)", entry["sourceMinusSurfaceM"], mat, flush=True)
        out.append(entry)
    meta = dict(
        file=path.name,
        url="/models/" + path.name,
        format="glTF 2.0 binary",
        sha256=sha,
        bytes=path.stat().st_size,
        triangles=ntri,
        vertices=len(pos),
        meshPrimitives=len(meshes),
        primitiveTriangles={k: len(f) for k, (p, f) in meshes.items()},
        bounds=dict(
            min=lo.tolist(),
            max=hi.tolist(),
            center=center.tolist(),
            radius=float(np.linalg.norm((hi - lo) / 2)),
        ),
        originE=534450.0,
        originN=3380050.0,
        originZ=20.0,
        worldScale=50.0,
        extent=dict(e0=533750, e1=535180, n0=3379470, n1=3380680),
        axes=["east", "up", "south"],
        cameraUp=[0, 1, 0],
        initialView=dict(
            position=[4.6, 31.6, 28.8], lookAt=[0.3, 0.54, -0.5], up=[0, 1, 0], fov=49, near=0.02, far=130
        ),
        coordinateRule="Use GLTFLoader scene directly. No scale, rotation, recentering or texture color conversion.",
        ortho=dict(
            source="whu_core_ortho.jpg",
            dimensions=[4096, 3464],
            sha256=imgsha,
            embeddedByteIdentical=True,
            uv="(E-533750)/1430, (3380680-N)/1210",
        ),
        attribution="© OpenStreetMap contributors, ODbL 1.0 https://www.openstreetmap.org/copyright",
        terrain=dict(
            gridSpacingM=5,
            gridSize=[287, 243],
            continuousCells=286 * 242,
            areaM2=1430 * 1210,
            lakeHeightM=d["water_z"],
            stadiumHeightM=d["floor"],
            validLasFraction=d["coverage"],
            rawLasCoverage=d["raw_coverage"],
            las=d["las"],
        ),
        buildings=len(d["buildings"]),
        facadeRGB=d["facadeRGB"],
        trees=d["trees"],
        foliage=dict(
            detailedTrees=d["detailedTrees"],
            geometry="three side profiles plus arched nadir crown, detailed forks near POIs",
            source="LAS height envelope + orthophoto tint + synthetic leaf atlas",
            alphaMode="MASK",
            trunkLocations="estimated, not surveyed",
        ),
        lighting="8-direction horizon AO and tree shadows in linear COLOR_0. Prelit foliage atlas.",
        fidelity="LAS terrain + OSM extrusions. Landmark roof profiles, windows, water datum and tree geometry are approximations.",
        maxPOIErrorM=max(a["worldErrorM"] for a in out),
        maxGeodeticRoundTripM=max(a["geodeticRoundTripM"] for a in out),
        maxAbsSourceSurfaceDeltaM=max(abs(a["sourceMinusSurfaceM"]) for a in out),
        hitCount=len(out),
        labelClearanceM=0.3,
        labelPolicy="Use labelScenePos directly (0.30 m above the highest hit), no additional Y offset. scenePos is the original navigation anchor. Optional mappedBuilding values target the named OSM structures.",
        pois=out,
    )
    path.with_suffix(".json").write_text(
        json.dumps(meta, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
    )
    print("Validated", ntri, "triangles", len(anchors), "anchors", sha, flush=True)
    return meta
