"""Render a contact sheet & verify center coverage every 45 degrees at each anchor."""
import subprocess
import tempfile
import json
import numpy as np
from PIL import Image
from assets import ROOT, save

folder = ROOT / "public/models"
m = json.loads((folder / "manifest.json").read_text())
w, h = 320, 200
views = []
for a in m["anchors"]:
    center = np.array(a["scenePos"])
    for angle in np.arange(8)*np.pi/4:
        eye = center + [a["orbitRadius"]*np.cos(angle), a["orbitHeight"], a["orbitRadius"]*np.sin(angle)]
        views.append([*eye, *(center + a["lookAtOffset"]), 50, w, h])
iv = m["initialView"]
views.append([*iv["pos"], *iv["lookAt"], iv["fov"], w*3, h*3])
with tempfile.TemporaryDirectory() as td:
    exe = td + "/audit"
    subprocess.run(["g++", "-I/usr/include/eigen3", "-std=c++17", "-O3",
                    str(ROOT / "scripts/check_views.cpp"), "-o", exe], check=True)
    raw = subprocess.check_output([exe, str(folder / m["file"])],
        input="".join(" ".join(map(str, v))+"\n" for v in views).encode())
pixels = np.frombuffer(raw, "<f4")
orbit = pixels[:48*h*w*4].reshape(6, 8, h, w, 4)
intro = pixels[48*h*w*4:].reshape(h*3, w*3, 4)
def write(image, name):
    rgb = image[:, :, :3] + (1-image[:, :, 3:])*[.79, .85, .89]
    Image.fromarray(np.uint8(np.clip(rgb*255, 0, 255))).save(ROOT/"docs"/name, quality=93)

write(orbit.transpose(0, 2, 1, 3, 4).reshape(h*6, w*8, 4), "anchor_views.jpg")
write(intro, "scene_preview.jpg")
center = orbit[:, :, 60:140, 96:224, 3].mean(axis=(2, 3))
frame = orbit[:, :, :, :, 3].mean(axis=(2, 3))
save(ROOT/"docs/view_audit.json", dict(sha256=m["sha256"], degrees=list(range(0, 360, 45)),
     rows=[a["id"] for a in m["anchors"]], centralMeanAlpha=center.astype(float).round(4).tolist(),
     fullMeanAlpha=frame.astype(float).round(4).tolist()))
print("min center and full opacity", center.min(), frame.min())
assert center.min() > .85 and frame.min() > .65
