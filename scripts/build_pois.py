"""Bind WHU WGS84 map locations to independent virtual camera targets by stable ID."""
import json
from assets import IDS, ROOT, save

A, B = "樱花经典线", "民国建筑线"
TEXTS = [
    ("武大牌坊", [A, B], "从珞珈门出发，先看牌坊上方的“国立武汉大学”。绕到背面，文、法、理、工、农、医六个字一一排开。沿着牌坊中间的门洞望进去，校园之旅就从这里开始。"),
    ("樱花大道", [A], "春天的樱花大道，一边是层层花枝，一边是依山而建的老斋舍。沿着道路慢慢向前，留意花丛中露出的拱门。穿过门洞，石阶一直通向樱顶。"),
    ("老图书馆", [A, B], "顺着石阶来到狮子山顶，老图书馆的屋脊从树梢上方露了出来。试着沿屋檐环绕一周，看看中式屋顶怎样落在对称的楼身上，再回望脚下层层展开的老斋舍。"),
    ("行政楼", [B], "九一二操场南边的行政楼，最早是武汉大学的工学院大楼。从操场上方向南望，先找到正中的入口，再把视线移向两翼，就能看清这组早期校园建筑的对称布局。"),
    ("万林艺术博物馆", [A], "在中心湖旁，万林艺术博物馆从树丛间探出一角。换个角度看看，悬挑的上层像一块伸向草地的岩石。把屋顶和身后的山坡放在同一幅画面里，轮廓格外分明。"),
    ("凌波门", [A, B], "穿过凌波门，东湖的水面在眼前铺开。一段段细长的栈桥伸向湖中，也留在了许多武大学子的毕业照里。把镜头慢慢拉远，看看岸线怎样把校园和湖面连在一起。"),
]


def build():
    geo = json.loads((ROOT / "data/geo_sources.json").read_text())
    m = json.loads((ROOT / "public/models/manifest.json").read_text())
    anchors = {a["id"]: a for a in m["anchors"]}
    assert set(anchors) == set(IDS) == set(geo["pois"])
    pois = []
    for key, (name, themes, text) in zip(IDS, TEXTS):
        coord = {k: geo["pois"][key][k] for k in ["lat", "lng", "elevation"]}
        pois.append(dict(**anchors[key], **coord, name=name, themes=themes,
                         narration=text, narrationSeconds=round(len(text)/4.0, 1)))
    zones = [
        dict(id="training-west", name="教学区模拟禁飞区", kind="NO_FLY",
             polygon=[[114.35474, 30.53681], [114.35569, 30.53688],
                      [114.35552, 30.53771], [114.35466, 30.53751]]),
        dict(id="training-east", name="湖畔模拟限高区", kind="HEIGHT_LIMIT", maxAltitudeM=80,
             polygon=[[114.36127, 30.54258], [114.36262, 30.54278],
                      [114.36273, 30.54372], [114.36179, 30.54410], [114.36113, 30.54355]])]
    save(ROOT / "data/whu_pois.json", dict(schemaVersion=1, crs="WGS84", simulationOnly=True,
         attribution=geo["attribution"], modelSha256=m["sha256"], home=dict(
             lat=30.53511, lng=114.35194, pos=m["initialView"]["pos"], lookAt=m["initialView"]["lookAt"]),
         flightAltitudeM=108, physicalOrbitRadiusM=12, pois=pois, noFlyZones=zones,
         fixedOrder=["gate", "wanlin", "admin", "sakura", "library", "lingbo"]))


if __name__ == "__main__":
    build()
