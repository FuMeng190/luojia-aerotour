"""Exercise the same evaluator on the five full-resolution camera files."""
import json
import subprocess
from PIL import Image
from assets import ROOT, save

source = ROOT / "public/sample_aerial"
meta = json.loads((source/"index.json").read_text())
subprocess.run(["npm","run","build"],cwd=ROOT/"tests",check=True)
program = """
const fs = require('node:fs')
const {evaluatePhoto} = require('./tests/.build')
const data = new Uint8ClampedArray(fs.readFileSync(0))
const [width,height] = process.argv.slice(1).map(Number)
console.log(JSON.stringify(evaluatePhoto({width,height,data})))
"""
out = {}
for item in meta["images"]:
    with Image.open(source/item["file"]) as im:
        im.load()
        result = subprocess.check_output(["node","-e",program,str(im.width),str(im.height)],
                                         input=im.convert("RGBA").tobytes(),cwd=ROOT)
    scores = json.loads(result)
    assert all(0 <= v <= 100 for k, v in scores.items() if k != "laplacianVariance")
    out[item["file"]] = scores
save(ROOT/"experiments/output/sample_scores.json", out)
