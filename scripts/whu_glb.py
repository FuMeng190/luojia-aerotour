"""Blender mesh construction, soft horizon AO and dependency-free glTF 2.0 packing."""

from io import BytesIO
import json
import struct
import numpy as np
from PIL import Image, ImageDraw, ImageFont
from scipy import ndimage as nd
from whu_land import MOD, POIS, ORG


def texture(kind):
    if kind == "Canopy":
        return (MOD.parents[1] / "data/whu_foliage_atlas.png").read_bytes()
    elif kind == "Bark":
        rng = np.random.default_rng(201)
        ridges = np.zeros((512, 128))
        for sx, sy, strength in [(0.6, 3, 0.37), (1.6, 22, 0.7), (4.6, 39, 0.39)]:
            noise = nd.gaussian_filter(rng.normal(size=ridges.shape), [sy, sx], mode="wrap")
            ridges += strength * noise / noise.std()
        shade = 0.95 + 0.29 * np.tanh(ridges) + 0.07 * np.sin(5 * ridges)
        im = Image.fromarray(np.uint8(shade[:, :, None] * [112, 94, 76]))
    elif kind == "Paving":
        im = Image.new("RGB", (256, 256), "#b8b5ac")
        dr = ImageDraw.Draw(im)
        for i in range(0, 256, 64):
            dr.line([0, i, 255, i], fill="#888982", width=2)
            for j in range((i // 64 % 2) * 64, 256, 128):
                dr.line([j, i, j, i + 64], fill="#888982", width=2)
    elif kind in ("Paifang", "Motto"):
        im = Image.new("RGB", (1024, 242), "#ded4bc")
        dr = ImageDraw.Draw(im)
        font = ImageFont.truetype("/usr/share/fonts/opentype/noto/NotoSerifCJK-Bold.ttc", 145, index=2)
        dr.rectangle((10, 8, 1013, 233), outline="#938d7e", width=5)
        for i, ch in enumerate(("國立武漢大學" if kind == "Paifang" else "文法理工農醫")[::-1]):
            dr.text((105 + i * 163, 112), ch, anchor="mm", font=font, fill="#263943")
    else:
        raise KeyError(kind)
    buf = BytesIO()
    im.save(buf, format="PNG")
    return buf.getvalue()


def ao(v, zbuf):
    # Integrate sin^2 of the elevation angle of the horizon around each vertex.
    x, y = (v[:, :2] + ORG).T.astype("i")
    shade = np.zeros(len(v))
    for t in np.arange(8) * np.pi / 4:
        horizon = np.zeros(len(v))
        for dist in (4, 10, 20, 40):
            obs = zbuf[
                (y + round(dist * np.sin(t))).clip(0, 1209), (x + round(dist * np.cos(t))).clip(0, 1429)
            ]
            horizon = np.maximum(horizon, (obs - v[:, 2] - 0.35) / dist)
        shade += horizon**2 / (1 + horizon**2)
    return 1 - 0.38 * shade / 8


def mesh(name, b, zbuf):
    import bpy

    coords = np.asarray(b.v, "f8")
    f = np.asarray(b.f, "i4")
    uv = np.asarray(b.uv, "f")
    # Cull true degeneracies before computing split normals.
    p, q, r = coords[f].transpose(1, 0, 2)
    f = f[np.linalg.norm(np.cross(q - p, r - p), axis=1) > 1e-5]
    local = ((coords - [0, 0, 20]) / 50).astype("f")
    m = bpy.data.meshes.new(name)
    m.vertices.add(len(local))
    m.vertices.foreach_set("co", local.ravel())
    m.loops.add(f.size)
    m.loops.foreach_set("vertex_index", f.ravel())
    m.polygons.add(len(f))
    m.polygons.foreach_set("loop_start", np.arange(0, f.size, 3, dtype="i4"))
    m.polygons.foreach_set("loop_total", np.full(len(f), 3, "i4"))
    smooth = name in ("Terrain", "Canopy", "Ridge", "Bark", "Gilt")
    m.polygons.foreach_set("use_smooth", np.full(len(f), smooth))
    m.update(calc_edges=True)
    o = bpy.data.objects.new(name, m)
    bpy.context.collection.objects.link(o)
    m.calc_normals_split()
    norms = np.empty((f.size, 3), "f")
    m.loops.foreach_get("normal", norms.ravel())
    if smooth:
        n = np.zeros_like(local)
        n[f.ravel()] = norms
        ix, inv = np.unique(f.ravel(), return_inverse=True)
        norm = n[ix]
    else:
        # Keep hard facade edges and UV seams. Share corners of coplanar faces.
        rec = np.column_stack((f.ravel(), np.round(norms * 1e4).astype("i4")))
        _, ii, inv = np.unique(rec, axis=0, return_index=True, return_inverse=True)
        ix, norm = f.ravel()[ii], norms[ii]

    def y_up(t):
        return np.ascontiguousarray(t[:, [0, 2, 1]] * [1, 1, -1], dtype="<f4")

    colors = ao(coords, zbuf)
    if name == "Terrain":
        colors *= b.shade
    rgba = np.full((len(colors), 4), 255, "u1")
    if name == "Canopy":
        rgba[:, :3] = np.rint(np.clip(colors[:, None] * b.tint, 0, 1) * 255)
    else:
        rgba[:, :3] = np.round(colors[:, None] * 255)
    if name in ("Limestone", "Plinth"):
        rgba[:, :3] = np.rint(255.0 * colors[:, None] * b.stoneTint)
        # World aligned box projection in metres. Hard edges split UV seams.
        vs = coords[ix]
        major = np.abs(norm).argmax(1)
        wallU = np.where(major == 0, vs[:, 1], vs[:, 0])
        wallV = np.where(major == 2, vs[:, 1], vs[:, 2])
        stoneUV = np.column_stack([wallU, -wallV]).astype("f") / 4.8
    return (
        y_up(local[ix]),
        y_up(norm),
        stoneUV if name in ("Limestone", "Plinth") else uv[ix],
        rgba[ix],
        inv.astype("<u2" if len(ix) < 65535 else "<u4"),
    )


class Writer:
    def __init__(self):
        self.buf = bytearray()
        self.doc = dict(
            asset=dict(
                version="2.0",
                generator="LuoJia / Blender split normals + EN orthographic UV",
                copyright="Building footprints © OpenStreetMap contributors, ODbL 1.0",
            ),
            extensionsUsed=["KHR_mesh_quantization", "KHR_materials_unlit"],
            extensionsRequired=["KHR_mesh_quantization"],
            scene=0,
            scenes=[dict(name="Wuhan University", nodes=[])],
            nodes=[],
            meshes=[],
            materials=[],
            images=[],
            textures=[],
            bufferViews=[],
            accessors=[],
        )

    def append(self, k, x):
        a = self.doc[k]
        a.append(x)
        return len(a) - 1

    def view(self, data, **kw):
        offset = len(self.buf)
        self.buf.extend(data)
        self.buf.extend(bytes(-len(data) % 4))
        return self.append("bufferViews", dict(buffer=0, byteOffset=offset, byteLength=len(data), **kw))

    def array(self, a, key):
        if key == "NORMAL":
            # glTF requires four-byte vertex alignment even for a signed byte VEC3.
            padded = np.zeros((len(a), 4), "i1")
            padded[:, :3] = np.rint(np.clip(a, -1, 1) * 127)
            view = self.view(padded.tobytes(), target=34962, byteStride=4)
            return self.append(
                "accessors",
                dict(componentType=5120, type="VEC3", normalized=True, count=len(a), bufferView=view),
            )
        size = 1 if a.ndim == 1 else a.shape[1]
        kind = {"f": 5126, "B": 5121, "H": 5123, "I": 5125}[a.dtype.char]
        desc = dict(
            componentType=kind,
            type="SCALAR" if size == 1 else f"VEC{size}",
            count=len(a),
            bufferView=self.view(a.tobytes(), target=34963 if key == "indices" else 34962),
        )
        if key == "POSITION":
            desc.update(min=a.min(0).tolist(), max=a.max(0).tolist())
        if key == "COLOR_0" or (key == "TEXCOORD_0" and kind == 5123):
            desc["normalized"] = True
        return self.append("accessors", desc)

    def node(self, **kw):
        self.doc["scenes"][0]["nodes"].append(self.append("nodes", kw))

    def export(self, path, batches, d):
        for name in [
            "Ortho",
            "Windows",
            "Arcade",
            "Stone",
            "Paifang",
            "Motto",
            "Paving",
            "Canopy",
            "Bark",
        ]:
            src = (
                (MOD / "whu_core_ortho.jpg").read_bytes()
                if name == "Ortho"
                else (d["wallTextures"][name] if name in d["wallTextures"] else texture(name))
            )
            i = self.append(
                "images",
                dict(
                    name=name,
                    bufferView=self.view(src),
                    mimeType="image/jpeg"
                    if name == "Ortho" or name in d["wallTextures"]
                    else "image/png",
                ),
            )
            self.append("textures", dict(source=i))
        from whu_facades import roof_normal, roof_axes

        normalImage = self.append(
            "images", dict(name="Tile relief", bufferView=self.view(roof_normal()), mimeType="image/png")
        )
        relief = self.append("textures", dict(source=normalImage))
        colors = dict(
            Tile="356665",
            Ridge="749990",
            Strata="555f61",
            Lake="55898c",
            Gilt="b5985f",
        )
        zbuf = nd.gaussian_filter(d["high"], 1.45)
        for name, b in batches.items():
            pos, norm, uv, rgba, idx = mesh(name, b, zbuf)
            print("Blender", name, len(pos), len(idx) // 3, flush=True)
            base = dict(
                metallicFactor=0.0, roughnessFactor=0.42 if name in ("Glass", "Lake", "Tile") else 0.88
            )
            if name in colors:
                s = np.frombuffer(bytes.fromhex(colors[name]), "u1") / 255
                base["baseColorFactor"] = [*(((s + 0.055) / 1.055) ** 2.4), 1.0]
            else:
                ref = {
                    "Glass": "Arcade",
                    "Marble": "Arcade",
                    "Limestone": "Stone",
                    "Plinth": "Stone",
                }.get(name, name)
                tex = next((i for i, img in enumerate(self.doc["images"]) if img["name"] == ref), 0)
                base["baseColorTexture"] = dict(index=tex)
            material = dict(name=name, pbrMetallicRoughness=base)
            if name == "Roof":
                material.update(normalTexture=dict(index=relief, texCoord=1, scale=0.84))
            if name == "Canopy":
                material.update(
                    alphaMode="MASK",
                    alphaCutoff=0.47,
                    doubleSided=True,
                    extensions={"KHR_materials_unlit": {}},
                )
            m = self.append("materials", material)
            attrs = dict(
                POSITION=self.array(pos, "POSITION"),
                NORMAL=self.array(norm, "NORMAL"),
                COLOR_0=self.array(rgba, "COLOR_0"),
            )
            if name not in colors:
                if name in ("Canopy", "Bark"):
                    assert uv.min() >= 0 and uv.max() <= 1
                    uv = np.rint(uv * 65535).astype("<u2")
                attrs["TEXCOORD_0"] = self.array(uv, "TEXCOORD_0")
            if name == "Roof":
                uv1, tng = roof_axes(pos, norm)
                attrs["TEXCOORD_1"] = self.array(uv1, "TEXCOORD_1")
                attrs["TANGENT"] = self.array(tng, "TANGENT")
            prim = dict(attributes=attrs, indices=self.array(idx, "indices"), material=m)
            self.node(name=name, mesh=self.append("meshes", dict(name=name, primitives=[prim])))
        for p in POIS:
            self.node(
                name="POI_" + p["id"], translation=p["scenePos"], extras=dict(id=p["id"], name=p["name"])
            )
        self.doc["buffers"] = [dict(byteLength=len(self.buf))]
        j = json.dumps(self.doc, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()
        j += b" " * (-len(j) % 4)
        with path.open("wb") as f:
            f.write(struct.pack("<4sIII4s", b"glTF", 2, 28 + len(j) + len(self.buf), len(j), b"JSON"))
            f.write(j)
            f.write(struct.pack("<I4s", len(self.buf), b"BIN\0"))
            f.write(self.buf)
        print("GLB bytes", path.stat().st_size, flush=True)
