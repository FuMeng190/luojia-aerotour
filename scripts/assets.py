"""Rebuild the unmodified photo set and the small map extract. No authentication."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from hashlib import sha256
from xml.etree import ElementTree
import gzip
import json
import os
import shutil
import time

import numpy as np
import requests
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
CACHE = Path(os.environ.get("LUOJIA_CACHE", Path.home() / ".cache/luojia"))
CACHE.mkdir(parents=True, exist_ok=True)
IDS = ["gate", "sakura", "library", "admin", "wanlin", "lingbo"]


def save(path, obj, compact=False):
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=None if compact else 2,
                               allow_nan=False) + "\n", encoding="utf8")


def digest(path):
    h = sha256()
    with path.open("rb") as f:
        for buf in iter(lambda: f.read(2**20), b""):
            h.update(buf)
    return h.hexdigest()


def fetch(name, url, checksum=None, interval=None):
    dest = CACHE / name
    dest.parent.mkdir(exist_ok=True, parents=True)
    valid = lambda p: (not interval or p.stat().st_size == interval[1] - interval[0] + 1) and (
        not checksum or digest(p) == checksum)
    if dest.exists() and valid(dest):
        return dest
    tmp = dest.with_suffix(".part")
    headers = {"User-Agent": "LuoJiaAeroTour/1.0 (educational dataset)"}
    if interval:
        headers["Range"] = "bytes=%d-%d" % interval
    for attempt in range(4):
        try:
            with requests.get(url, headers=headers, stream=True, timeout=(15, 75)) as resp:
                resp.raise_for_status()
                if interval and (resp.status_code != 206 or not resp.headers.get(
                        "Content-Range", "").startswith("bytes %d-%d/" % interval)):
                    raise ValueError("Unexpected HTTP range")
                with tmp.open("wb") as f:
                    for chunk in resp.iter_content(262144):
                        f.write(chunk)
            if not valid(tmp):
                raise ValueError(f"Download validation failed for {name}")
            tmp.replace(dest)
            return dest
        except (requests.RequestException, ValueError):
            if attempt == 3:
                raise
            time.sleep(2 ** attempt)


def photos():
    repo = "pierotofy/drone_dataset_sheffield_cross"
    rev = "143f556ea3128835ab46cd694714f8f78319699b"
    sha = [
        "233c9ed062e707f107bf9f4a9aa0278b005ef6f505cc207f453f9c2e9097b513",
        "9799e855261f090c393d54deb65b10d61a29bdfa155c890892bd935a1346d787",
        "7c102890bb5f3aa6951a37ec91bd96a00f4720310630ab8ece2958e779f56196",
        "f2cd8ea4fefcded7dec8aab3f141909da5fe9d5b88f66892835f56e8de32bd02",
        "90527674a9631183ee9da57f67192eb062f36bd8ca54ae3c8508bdee88623276"]
    folder = ROOT / "public/sample_aerial"

    def copy(pair):
        n, checksum = pair
        filename = f"DJI_{n:04}.JPG"
        url = f"https://raw.githubusercontent.com/{repo}/{rev}/{filename}"
        path = fetch(filename, url, checksum)
        with Image.open(path) as im:
            im.load()
            exif = im.getexif()
            entry = dict(file=filename, url="/sample_aerial/" + filename, source=url,
                         width=im.width, height=im.height, sha256=checksum, bytes=path.stat().st_size,
                         camera=exif[272].strip("\x00"), takenAt=exif[306])
        shutil.copyfile(path, folder / filename)
        return entry

    with ThreadPoolExecutor(3) as pool:
        images = list(pool.map(copy, zip(range(88, 209, 30), sha)))
    save(folder / "index.json", dict(dataset="Sheffield Cross", site="Sheffield Park, Florida, USA",
         isWHU=False, isModelInput=False, license=f"https://github.com/{repo}/blob/{rev}/LICENSE",
         images=images))


def geography():
    boxes = {"mapwest": "114.345,30.528,114.355,30.539",
             "openmap": "114.354,30.526,114.373,30.549"}
    osm = "https://api.openstreetmap.org/api/0.6/map?bbox="
    hgt = "https://s3.amazonaws.com/elevation-tiles-prod/skadi/N30/N30E114.hgt.gz"
    tile = fetch("skadi.gz", hgt, "6771bf0c7235b55d2d25278a80022a47e8398d8c1fb0e573b273e84cda02ba81")
    with gzip.open(tile) as fp:
        grid = np.frombuffer(fp.read(), ">i2").reshape(3601, 3601)
    nodes, ways = {}, {}
    for name, box in boxes.items():
        tree = ElementTree.parse(fetch(name, osm + box))
        for node in tree.findall("node"):
            nodes[node.get("id")] = [float(node.get(k)) for k in ("lat", "lon")]
        ways.update({w.get("id"): w for w in tree.findall("way")})

    def coords(w):
        return np.array([nodes[p.get("ref")] for p in w.findall("nd")])

    # Numeric centroids near a local origin avoid loss of precision.
    ref = {}
    for key, osm_id in zip(IDS, ["1389860246", "103938246", "103753737",
                                "103753740", "103752732", "1199819110"]):
        if key == "lingbo":
            pos, method, kind = nodes[osm_id], "node", "node"
        else:
            pts = coords(ways[osm_id])
            kind = "way"
            if key == "sakura":
                ds = np.diff(pts, axis=0) * [1, np.cos(np.deg2rad(30.54))]
                arc = np.r_[0, np.cumsum(np.linalg.norm(ds, axis=1))]
                pos = [np.interp(arc[-1] / 2, arc, v) for v in pts.T]
                method = "halfway along road"
            else:
                origin = pts.mean(axis=0)
                a, b = pts[:-1] - origin, pts[1:] - origin
                cross = a[:, 0] * b[:, 1] - a[:, 1] * b[:, 0]
                pos = origin + ((a + b) * cross[:, None]).sum(axis=0) / (3 * cross.sum())
                method = "footprint centroid"
        lat, lng = map(lambda x: round(float(x), 7), pos)
        y, x = (31 - lat) * 3600, (lng - 114) * 3600
        i, j = int(y), int(x)
        patch = grid[i:i+2, j:j+2]
        assert np.min(patch) > -32768
        z = [1+i-y, y-i] @ patch @ [1+j-x, x-j]
        ref[key] = dict(lat=lat, lng=lng, elevation=round(float(z), 1), method=method,
                        osm=f"https://www.openstreetmap.org/{kind}/{osm_id}")
    save(ROOT / "data/geo_sources.json", dict(pois=ref, elevation=hgt,
         interpolation="bilinear, arcsecond grid, m", extracts=[osm + b for b in boxes.values()],
         attribution="© OpenStreetMap contributors, ODbL 1.0 https://www.openstreetmap.org/copyright"))
    # Thin unlabeled context for the experimental map. Coordinates follow GeoJSON.
    features = []
    for oid, way in sorted(ways.items()):
        tags = {t.get("k"): t.get("v") for t in way.findall("tag")}
        kind = ("building" if "building" in tags else "water" if tags.get("natural") == "water"
                else "road" if tags.get("highway") in {"residential", "tertiary", "unclassified",
                "secondary", "primary", "service", "pedestrian", "living_street"} else None)
        if not kind:
            continue
        pts = coords(way)
        if not np.any(((pts > [30.534, 114.350]) & (pts < [30.548, 114.368])).all(axis=1)):
            continue
        xy = pts[:, ::-1].round(6).tolist()
        if kind != "road" and (len(xy) < 4 or xy[0] != xy[-1]):
            continue
        geom = dict(type="LineString", coordinates=xy) if kind == "road" else dict(
            type="Polygon", coordinates=[xy])
        features.append(dict(type="Feature", id=int(oid), properties=dict(kind=kind), geometry=geom))
    save(ROOT / "data/context.geojson", dict(type="FeatureCollection", features=features,
         attribution="© OpenStreetMap contributors, ODbL 1.0 https://www.openstreetmap.org/copyright"), True)


if __name__ == "__main__":
    photos()
    geography()
