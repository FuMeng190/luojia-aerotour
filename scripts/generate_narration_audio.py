#!/usr/bin/env python3
"""Update rich WHU landmark narrations in data/whu_pois_real.json (never touches baseline whu_pois.json)
and generate natural Amap-style Chinese tour-guide audio via edge-tts (zh-CN-XiaoxiaoNeural).
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import edge_tts

ROOT = Path(__file__).resolve().parent.parent
POI_FILE = ROOT / "data" / "whu_pois_real.json"
OUT_DIR = ROOT / "public" / "audio" / "narration"

VOICE = "zh-CN-XiaoxiaoNeural"
RATE = "-4%"  # Calm, clear, friendly navigation/tour-guide pace
PITCH = "+0Hz"

RICH_NARRATIONS: dict[str, str] = {
    "gate": (
        "欢迎来到武汉大学，我们现在位于国立武汉大学牌坊上方。"
        "这座六柱五间、石构稳重的牌坊，是珞珈山百年学府最具代表性的门户。"
        "正面镌刻着“国立武汉大学”六个苍劲大字，绕到背面，还能看到“文、法、理、工、农、医”六个字依次排开，"
        "记录着学校早年的学科布局。穿过门洞向前望去，树影婆娑，我们的云游珞珈空中之旅，就从这里正式启程。"
    ),
    "sakura": (
        "您现在飞临的是武汉大学最著名的樱花大道。"
        "这条蜿蜒于狮子山麓的林荫步道，一侧是层层叠叠的花枝树冠，一侧是依山而筑的百年老斋舍。"
        "每逢三月春风拂面，粉白花海沿山道铺展开来，与青砖灰墙、孔雀蓝琉璃瓦交相辉映。"
        "沿着大道缓缓向前，留意花丛间掩映的石砌拱门，顺着门洞里的石阶拾级而上，就能直达视野开阔的樱顶。"
    ),
    "library": (
        "顺着百步梯登上狮子山顶，映入眼帘的就是武汉大学老图书馆。"
        "这座建筑由建筑师开尔斯规划设计，主体采用中西合璧的庄重对称格局，"
        "上方覆盖着双层孔雀蓝琉璃瓦歇山屋顶，檐角轻盈翘起，宝顶在阳光下熠熠生辉。"
        "从空中环绕一周，既能细看飞檐斗拱与立面柱廊的层次，也能俯瞰脚下层层叠叠的老斋舍，远眺烟波浩渺的东湖。"
    ),
    "admin": (
        "九一二操场南侧这座庄重典雅的建筑，是武汉大学行政楼，它早年曾作为工学院大楼使用。"
        "整座楼体坐北朝南，沿中轴线严谨对称展开，中段入口柱廊挺拔，两翼辅楼舒展稳重，"
        "配以灰白石质墙面与绿色琉璃坡屋顶，展现出民国时期大学建筑端庄大气的比例与秩序。"
        "从操场上空向南俯瞰，它的整体轮廓与周边的苍翠林荫构成了一幅协调的校园画卷。"
    ),
    "wanlin": (
        "穿过郁郁葱葱的林海，您现在看到的是万林艺术博物馆。"
        "与周边的历史琉璃瓦建筑不同，它采用极具雕塑感的现代几何造型，"
        "大跨度悬挑的上层体量宛如一块静静落于珞珈山坡的巨石，外立面简约利落，"
        "与草坪、树木和远山形成有趣的古今对话。将倾斜的屋顶折线与背后的狮子山纳入同一画面，建筑轮廓格外鲜明。"
    ),
    "lingbo": (
        "现在我们越过校园东北边缘，来到连接武大与东湖的凌波门。"
        "走出这道不起眼的校门，开阔的东湖水面便毫无保留地在眼前铺展开来。"
        "几段细长的水泥栈桥向湖心延伸，水面波光潋滟，远山如黛。"
        "无论是清晨迎着朝阳观日出，还是毕业季站在栈桥上合影留念，凌波门都是无数武大学子心中最温柔的记忆。"
    ),
    "laozhaishe": (
        "紧邻樱花大道的老斋舍，也被称为“樱花城堡”，是武汉大学建校初期极具代表性的学生宿舍群。"
        "整组建筑巧妙顺应狮子山南坡的地形起伏，由四栋依山叠建的楼体借石阶与拱门相连，"
        "门洞与屋宇按《千字文》“天地玄黄、宇宙洪荒”依次命名。"
        "从高处俯瞰，青灰石墙、连续拱窗与顶部碧瓦层层错落，仿佛一座隐映在花树之间的山间城堡。"
    ),
    "lixuelou": (
        "坐落在狮子山腰的理学楼，与早期的工学院、文学院遥相呼应，共同勾勒出武汉大学最初的校园中轴骨架。"
        "楼体以厚重敦实的石质立面为基底，规则排列的拱窗与对称山墙体现了民国校园规划讲究采光、通风与秩序的理念。"
        "周围古树参天，林冠起伏之间，碧绿的屋脊线条若隐若现，诉说着近百年的学术传承。"
    ),
    "songqing": (
        "位于九一二操场东侧的宋卿体育馆，是为纪念民国时期曾任大总统的黎元洪而建，"
        "由建筑师开尔斯设计，落成于一九三六年。"
        "它以大跨度钢桁架拱形屋面和精巧的山墙造型闻名，在传统中式审美中融入了当时的先进结构力学。"
        "在低空斜视角下，挺拔的屋顶弧线与操场跑道、四周林荫层次分明，见证了武大几代人的青春与喝彩。"
    ),
    "playground": (
        "现在我们正处于武汉大学最开阔的中央公共空间——九一二操场。"
        "这里三面被狮子山坡、老斋舍、行政楼与宋卿体育馆环抱，红色塑胶跑道与中央草坪色彩鲜明。"
        "从高空缓缓环视一圈，百年历史建筑的灰墙碧瓦尽收眼底。"
        "平时这里是同学们晨跑、踢球、举办迎新晚会和毕业典礼的地方，也是整座校园最具活力的心脏地带。"
    ),
}


async def generate_all() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    data = json.loads(POI_FILE.read_text(encoding="utf-8"))
    for poi in data["pois"]:
        pid = poi["id"]
        if pid in RICH_NARRATIONS:
            poi["narration"] = RICH_NARRATIONS[pid]
        text = poi["narration"]
        out_path = OUT_DIR / f"{pid}.mp3"
        comm = edge_tts.Communicate(text=text, voice=VOICE, rate=RATE, pitch=PITCH)
        await comm.save(str(out_path))
        size_kb = out_path.stat().st_size / 1024
        print(f"Generated {out_path.name:18s} ({len(text):3d} chars, {size_kb:6.1f} KB)")

    POI_FILE.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    total_mb = sum(p.stat().st_size for p in OUT_DIR.glob("*.mp3")) / (1024 * 1024)
    print(f"Done. Total narration audio: {total_mb:.2f} MB")


if __name__ == "__main__":
    asyncio.run(generate_all())
