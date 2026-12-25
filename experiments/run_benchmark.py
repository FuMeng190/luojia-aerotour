"""Enumerate the 57 paired scenarios, invoke TS once and export auditable figures."""
import csv
import hashlib
import itertools
import json
import math
import os
from pathlib import Path
import subprocess
import warnings

import matplotlib as mpl
mpl.use("Agg")
import matplotlib.pyplot as plt
from matplotlib import font_manager, patheffects as pe
from matplotlib.collections import LineCollection, PolyCollection
from matplotlib.lines import Line2D
from matplotlib.patches import Patch
import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "experiments/output"
DATA = ROOT / "data/whu_pois.json"
EXAMPLE = ["gate", "admin", "library"]
FIX, OPT, INK, MID = "#AD4B16", "#006990", "#162D41", "#42586B"
METRICS = ["distanceM", "durationS", "energyWh", "batteryPct"]
DPI = 300


def simulate(campus):
    ids = [p["id"] for p in campus["pois"]]
    comb = [list(s) for k in range(2, 7) for s in itertools.combinations(ids, k)]
    if not (ROOT / "tests/node_modules/.bin/tsc").exists():
        subprocess.run(["npm", "ci", "--ignore-scripts", "--no-audit", "--no-fund"], cwd=ROOT/"tests", check=True)
    subprocess.run(["npm", "run", "build"], cwd=ROOT/"tests", check=True)
    payload = dict(campus=campus, combinations=comb, example=EXAMPLE)
    run = subprocess.run(["node", "experiments/evaluate.cjs"], cwd=ROOT, input=json.dumps(payload),
                         text=True, stdout=subprocess.PIPE, check=True)
    obj = json.loads(run.stdout)
    names = {p["id"]: p["name"] for p in campus["pois"]}
    rows = []
    for pair in obj["results"]:
        selected = pair["ids"]
        row = dict(k=len(selected), ids="|".join(selected), names="、".join(names[k] for k in selected))
        for group in ("fixed", "custom", "retained"):
            for key, value in pair[group].items():
                if group == "retained" and key in ("campusCoveragePct", "coveragePct"):
                    continue
                assert key == "order" or math.isfinite(value)
                row[group+"_"+key] = value
        for key in METRICS:
            row["savingPct_"+key] = 100 * (1-row["custom_"+key]/row["fixed_"+key])
            row["reorderPct_"+key] = 100 * (1-row["custom_"+key]/row["retained_"+key])
            assert row["reorderPct_"+key] >= -1e-8
            if len(selected) < 6:
                assert row["savingPct_"+key] > 0
        assert row["custom_coveragePct"] == row["fixed_coveragePct"] == 100
        rows.append(row)
    assert len(rows) == len(set(r["ids"] for r in rows)) == 57
    with (OUT/"benchmark_results.csv").open("w", encoding="utf-8-sig", newline="") as fp:
        writer = csv.DictWriter(fp, fieldnames=rows[0])
        writer.writeheader()
        writer.writerows(rows)
    return rows, obj["map"], obj["model"]


def aggregate(rows):
    groups = {str(k): [r for r in rows if r["k"] == k] for k in range(2, 7)}
    groups.update(all=rows, proper=[r for r in rows if r["k"] < 6])
    output = {}
    for key, cases in groups.items():
        group = {"n": len(cases)}
        for metric in METRICS:
            item = {}
            for prefix in ("fixed", "custom", "retained", "savingPct", "reorderPct"):
                v = [r[prefix+"_"+metric] for r in cases]
                item[prefix+"Mean"] = sum(v)/len(v)
                if prefix == "custom":
                    item.update(customMin=min(v), customMax=max(v))
            group[metric] = item
        output[key] = group
    return output


def configure_fonts():
    # Use the simplified Chinese face in the TTC, independent of Matplotlib's default index.
    from fontTools.ttLib import TTFont
    for style in ("Regular", "Bold"):
        spec = "Noto Sans CJK SC:style=" + style
        result = subprocess.check_output(["fc-match", "-f", "%{file}|%{index}", spec], text=True)
        path, face = result.split("|")
        font = TTFont(path, fontNumber=int(face or "0"), lazy=True, recalcBBoxes=False)
        if not all(ord(c) in font.getBestCmap() for c in "珞珈航线樱耗"):
            raise RuntimeError("请安装 fonts-noto-cjk")
        target = Path(os.environ.get("LUOJIA_CACHE", Path.home()/".cache/luojia"))/"fonts"/(style+".otf")
        target.parent.mkdir(parents=True, exist_ok=True)
        if not target.is_file() or target.stat().st_mtime < Path(path).stat().st_mtime:
            font.save(target)
        font.close()
        font_manager.fontManager.addfont(str(target))
    return font_manager.FontProperties(fname=str(target)).get_name()


def export(fig, name):
    dest = OUT/(name+".png")
    fig.savefig(dest, dpi=DPI, facecolor="white", metadata={"Title":name, "Author":"LuoJia AeroTour"})
    plt.close(fig)
    with Image.open(dest) as im:
        im.load()
        assert all(abs(d-DPI) < .1 for d in im.info["dpi"])
        assert im.getextrema()[-1] == (255, 255)
        return dict(size=im.size, dpi=im.info["dpi"], sha256=hashlib.sha256(dest.read_bytes()).hexdigest())


def draw_context(ax, campus, data):
    obj = json.loads((ROOT/"data/context.geojson").read_text())
    sets = {"water":[], "building":[], "road":[]}
    base = [campus["home"]["lng"], campus["home"]["lat"]]
    for f in obj["features"]:
        kind = f["properties"]["kind"]
        pts = f["geometry"]["coordinates"]
        xy = (np.array(pts if kind == "road" else pts[0])-base)*data["factors"]
        sets[kind].append(xy)
    for kind, color in (("water", "#D6EAF1"), ("building", "#E1E6E7")):
        ax.add_collection(PolyCollection(sets[kind], color=color, linewidths=0, zorder=0))
    ax.add_collection(LineCollection(sets["road"], colors="#CFD7DA", linewidths=.6, zorder=.1))


def map_figure(campus, data, example):
    fig = plt.figure(figsize=(10, 7.5))
    ax = fig.add_axes([.081,.122,.633,.775])
    ax.set_facecolor("#F7F9F8")
    draw_context(ax,campus,data)
    ax.set_aspect("equal", adjustable="box")
    ax.set_xlim(-130, 1470)
    ax.set_ylim(-115, 1355)
    ax.set_xticks(range(0, 1401, 200))
    ax.set_yticks(range(0, 1301, 200))
    ax.set_xlabel("相对起降点向东距离（m）")
    ax.set_ylabel("相对起降点向北距离（m）")
    ax.grid(color="#C4CFD3", lw=.45, ls=(0,(3,4)), zorder=.3)
    ax.set_axisbelow(True)
    for spine in ax.spines.values():
        spine.set_color("#B9C7CD")
    zone_colors = ["#9F334F", "#6C4A91"]
    for i, poly in enumerate(data["polygons"]):
        p = np.array(poly)
        ax.fill(*p.T, facecolor=["#F5DDE2","#E7E1F2"][i], edgecolor=zone_colors[i],
                lw=1.1, hatch=["////","...."][i], zorder=2)
    halos = [pe.withStroke(linewidth=3.1, foreground="white")]
    for name, color, style, width in [("fixed",FIX,(0,(4,2)),3.2),("custom",OPT,"-",1.75)]:
        for leg in data[name]:
            pts = np.array(leg["path"])
            ax.plot(*pts.T, color=color, lw=width, ls=style, solid_capstyle="round", zorder=3)
        for spot in data["spots"]:
            if name=="fixed" or spot["id"] in EXAMPLE:
                ax.add_patch(plt.Circle(spot["xy"], campus["physicalOrbitRadiusM"], fill=False,
                                        color=color, lw=1, zorder=3))
    offsets = dict(gate=(8,-7), wanlin=(0,-6), library=(-7,5), sakura=(7,4),
                   admin=(8,-3), lingbo=(0,9))
    for p in data["spots"]:
        xy = p["xy"]
        selected = p["id"] in EXAMPLE
        dx,dy = offsets[p["id"]]
        ax.scatter(*xy, s=60, marker="o" if selected else "s", color=OPT if selected else FIX,
                   edgecolors="white", linewidths=1.2, zorder=5)
        ax.annotate(p["name"], xy, (dx,dy), textcoords="offset points", fontsize=10,
                    weight="bold", ha="right" if dx<0 else "center" if not dx else "left",
                    va="top" if dy < 0 else "bottom", color=INK, path_effects=halos, zorder=6)
    ax.scatter(0,0,marker="D",s=62,color=INK,edgecolors="white",zorder=5)
    ax.annotate("起降点",(0,0),(-1,-12),textcoords="offset points",ha="center",va="top",
                color=INK, weight="bold", path_effects=halos, zorder=6)
    ax.annotate("北",(25,1270),ha="center",weight="bold",color=INK)
    ax.annotate("",(25,1250),(25,1120),arrowprops=dict(color=INK,arrowstyle="-|>",lw=1.5))
    ax.plot([1120,1320],[25,25],color=INK,marker="|",lw=2)
    ax.text(1220,51,"200 m",ha="center",fontsize=9,color=INK,path_effects=halos)
    fig.text(.075,.944,"武汉大学校园模拟航线",size=17,weight="bold",color=INK)
    fig.text(.719,.944,"三景点任务  /  双路线对照",size=11,color=MID)
    fig.add_artist(Line2D([.08,.962],[.921,.921],transform=fig.transFigure,color="#C2D0D6",lw=.8))
    handles=[
        Line2D([],[],color=FIX,marker="s",ls="--",lw=2.5,label="固定全览 · 六处"),
        Line2D([],[],color=OPT,marker="o",lw=2,label="按需定制 · 三处"),
        Patch(fc="#F5DDE2",ec=zone_colors[0],hatch="////",label="模拟禁飞区"),
        Patch(fc="#E7E1F2",ec=zone_colors[1],hatch="....",label="模拟限高区（80 m）")]
    fig.legend(handles=handles,loc="upper left",bbox_to_anchor=(.72,.881),frameon=False,
               fontsize=10,handlelength=2.7,labelspacing=1.15,borderaxespad=0)
    fig.text(.724,.63,"定制访问顺序",size=11,color=INK,weight="bold")
    names={p["id"]:p["name"] for p in data["spots"]}
    for i, key in enumerate(example["custom_order"].split("|")):
        fig.text(.726,.58-i*.05,f"0{i+1}    {names[key]}",size=10,color=OPT)
    fig.text(.724,.402,"闭合航程（含环绕）",size=11,color=INK,weight="bold")
    for y,which,label,color in [(.35,"fixed","固定",FIX),(.30,"custom","定制",OPT)]:
        fig.text(.725,y,label,size=10,color=color)
        fig.text(.949,y,f'{example[which+"_distanceM"]:,.0f} m',size=11,color=color,ha="right",weight="bold")
    fig.text(.724,.211,f'航程减少 {example["savingPct_distanceM"]:.1f}%',size=13,weight="bold",color=OPT)
    fig.text(.724,.151,"模拟飞行高度为海拔 108 m\n两处区域均执行绕飞",size=9,color=MID,linespacing=1.55)
    fig.text(.081,.025,"地理底图 © OpenStreetMap 贡献者（ODbL）    ·    图中仅示建筑及部分道路，模拟区域仅用于教学。",fontsize=8.5,color=MID)
    return export(fig,"route_comparison")


def metrics_figure(rows, summary):
    fig, axes = plt.subplots(1,3,figsize=(12.5,5.45))
    fig.subplots_adjust(left=.056, right=.985, top=.719, bottom=.206, wspace=.23)
    fig.text(.044,.898,"勾选景点数量与飞行成本",size=17,weight="bold",color=INK)
    fig.text(.045,.815,"全部 57 种勾选组合    /    含返航、360° 环绕和定点拍摄",size=10.5,color=MID)
    fig.legend(handles=[Patch(fc=FIX, ec="#F5D6C7", hatch="//", label="固定全览"), Patch(fc=OPT, label="按需定制"),
                        Line2D([],[],marker="o",mfc="white",mec=INK,markersize=4,ls="none",label="单个定制任务")],
               ncol=3,frameon=False,fontsize=10,loc="upper right",bbox_to_anchor=(.982,.963),handlelength=1.5)
    x = np.arange(5)
    for i,(ax,key,name,scale,ticks) in enumerate(zip(axes,METRICS,("航程（km）","耗时（min）","能耗（Wh）"),
           [1e-3,1/60,1],[np.arange(6),np.arange(0,13,3),np.arange(0,36,7)])):
        vals=[summary[str(k)][key] for k in range(2,7)]
        a=np.array([v["fixedMean"] for v in vals])*scale
        b=np.array([v["customMean"] for v in vals])*scale
        ax.set_title(f"{'ABC'[i]}   {name}",loc="left",color=INK,fontsize=12,fontweight="bold",pad=10)
        ax.set_yticks(ticks)
        ax.set_xlim(-.55,4.55)
        ax.set_ylim(0,max(ticks[-1],a.max()*1.215))
        ax.grid(axis="y",ls="-",color="#D9E1E5",lw=.6)
        ax.set_axisbelow(True)
        ax.bar(x-.185,a,width=.34,color=FIX,edgecolor="#EAC2AA",linewidth=0,hatch="//")
        ax.bar(x+.185,b,width=.34,color=OPT)
        for j,k in enumerate(range(2,7)):
            raw=sorted([r["custom_"+key]*scale for r in rows if r["k"]==k])
            offsets=np.array([0.,-.087,.087,-.043,.043])
            dx=[offsets[n%5] for n in range(len(raw))]
            ax.scatter(j+.185+np.array(dx),raw,s=9,facecolors="white",edgecolors=INK,lw=.5,zorder=3)
            ax.text(j,1.042*a[j],f'−{vals[j]["savingPctMean"]:.1f}%',ha="center",va="bottom",
                    fontsize=8.5,color=OPT,weight="bold")
        ax.set_xticks(x, [f'{k} 处\n{summary[str(k)]["n"]} 组' for k in range(2,7)])
        ax.tick_params(axis="both",labelsize=8.5,length=0,pad=5)
        ax.spines[["top","right","left"]].set_visible(False)
        ax.spines["bottom"].set_color("#99ABB5")
    fig.text(.045,.045,"柱高为组内算术均值，柱顶百分比为定制相对固定全览的降幅。各组穷举全部组合，散点沿横向错开以便辨认。",size=9,color=MID)
    return export(fig,"metrics_comparison")


def main():
    OUT.mkdir(exist_ok=True)
    campus = json.loads(DATA.read_text())
    rows, map_data, model = simulate(campus)
    example = next(r for r in rows if set(r["ids"].split("|")) == set(EXAMPLE))
    summary = aggregate(rows)
    warnings.filterwarnings("error", message="Glyph .* missing from current font.*")
    with mpl.rc_context({"font.family":configure_fonts(), "font.size":9.5, "axes.unicode_minus":False,
                         "axes.labelcolor":INK,"xtick.color":MID,"ytick.color":MID,"text.color":INK}):
        meta = {"route":map_figure(campus,map_data,example), "metrics":metrics_figure(rows,summary)}
    record = dict(groups=summary, model=model, example=example["ids"], figures=meta,
                  dataSha256=hashlib.sha256(DATA.read_bytes()).hexdigest(),
                  csvSha256=hashlib.sha256((OUT/"benchmark_results.csv").read_bytes()).hexdigest(),
                  versions=dict(numpy=np.__version__, matplotlib=mpl.__version__,
                                node=subprocess.check_output(["node","-v"],text=True).strip()))
    (OUT/"summary.json").write_text(json.dumps(record,indent=2,ensure_ascii=False,allow_nan=False)+"\n")
    (OUT/"route_example.json").write_text(json.dumps(map_data,ensure_ascii=False,allow_nan=False)+"\n")
    for k,g in summary.items():
        print(k,g["n"]," ".join(f"{m}: {g[m]['customMean']:.3f} (-{g[m]['savingPctMean']:.2f}%)"
                                  for m in METRICS))


if __name__ == "__main__":
    main()
