"""Verify that figures, measurements and current public assets are the same run."""
import csv
from itertools import combinations
from math import isclose, pi
import json

import numpy as np
from PIL import Image
from assets import ROOT, digest, save


def read(path):
    return json.loads(path.read_text())


def check():
    output = ROOT / "experiments/output"
    public = ROOT / "public"
    summary = read(output/"summary.json")
    config = ROOT / "data/whu_pois.json"
    data = read(config)
    model = read(public/"models/manifest.json")
    audit = read(ROOT/"docs/view_audit.json")
    assert digest(config) == summary["dataSha256"]
    assert digest(public/"models"/model["file"]) == audit["sha256"] == model["sha256"] == data["modelSha256"]
    assert audit["rows"] == [a["id"] for a in model["anchors"]]
    assert np.array(audit["centralMeanAlpha"]).shape == (6, 8)
    assert np.min(audit["centralMeanAlpha"]) > .85 and np.min(audit["fullMeanAlpha"]) > .65
    positions = np.fromfile(public/"models"/model["file"], "<f4").reshape(-1, 8)[:, :3].copy()
    assert len(positions) == model["gaussianCount"]
    for p in data["pois"]:
        assert np.any(np.all(positions == p["scenePos"], axis=1))
    for name, meta in summary["figures"].items():
        path = output/f"{name}_comparison.png"
        assert digest(path) == meta["sha256"]
        with Image.open(path) as im:
            im.load()
            assert list(im.size) == meta["size"]
            assert min(im.size) >= 1500 and all(abs(d-300) < .01 for d in im.info["dpi"])
    scores = read(output/"sample_scores.json")
    assert sorted(scores) == sorted(i["file"] for i in read(public/"sample_aerial/index.json")["images"])
    assert all(0 <= s["total"] <= 100 for s in scores.values())
    table = output/"benchmark_results.csv"
    assert digest(table) == summary["csvSha256"]
    with table.open(encoding="utf-8-sig") as fp:
        rows = list(csv.DictReader(fp))
    expected = {frozenset(pair) for k in range(2, 7) for pair in combinations(data["fixedOrder"], k)}
    assert len(rows) == 57 and {frozenset(r["ids"].split("|")) for r in rows} == expected
    model_params = summary["model"]
    for r in rows:
        selection = set(r["ids"].split("|"))
        assert int(r["k"]) == len(selection)
        for mode in ("fixed", "retained", "custom"):
            order = r[mode+"_order"].split("|")
            assert set(order) == (set(data["fixedOrder"]) if mode == "fixed" else selection)
            assert len(order) == len(set(order))
            d = float(r[mode+"_cruiseM"])
            circle = len(order)*2*pi*data["physicalOrbitRadiusM"]
            cruisetime, orbittime = d/model_params["cruiseMps"], circle/model_params["orbitMps"]
            hold = len(order)*model_params["captureS"]
            wh = (cruisetime*model_params["cruiseW"]+orbittime*model_params["orbitW"]
                  +hold*model_params["hoverW"])/3600
            for metric, value in [("distanceM", d+circle), ("durationS", cruisetime+orbittime+hold),
                                  ("energyWh", wh), ("batteryPct", 100*wh/model_params["batteryWh"])]:
                assert isclose(float(r[mode+"_"+metric]), value)
        for key in ("distanceM", "durationS", "energyWh", "batteryPct"):
            f, c, a = [float(r[p+"_"+key]) for p in ("fixed", "custom", "retained")]
            assert c <= a + 1e-7 and c < f
            assert isclose(float(r["savingPct_"+key]), 100*(1-c/f), abs_tol=1e-8)
            assert isclose(float(r["reorderPct_"+key]), 100*(1-c/a), abs_tol=1e-8)
    for k, stats in summary["groups"].items():
        chosen = [r for r in rows if k == "all" or k == r["k"] or (k == "proper" and r["k"] != "6")]
        assert len(chosen) == stats["n"]
        for key in ("distanceM", "durationS", "energyWh", "batteryPct"):
            for prefix in ("fixed", "custom", "retained", "savingPct", "reorderPct"):
                assert isclose(np.mean([float(r[prefix+"_"+key]) for r in chosen]),
                               stats[key][prefix+"Mean"], abs_tol=1e-8)
    report = dict(modelSha256=model["sha256"], benchmarkSha256=digest(table), dataSha256=digest(config),
                  cameraViews=48, photos=len(scores), pairedScenarios=len(rows), figures=len(summary["figures"]),
                  minCenterAlpha=float(np.min(audit["centralMeanAlpha"])),
                  minFrameAlpha=float(np.min(audit["fullMeanAlpha"])))
    save(ROOT/"docs/verification.json", report)
    print("Verified", report)


if __name__ == "__main__":
    check()
