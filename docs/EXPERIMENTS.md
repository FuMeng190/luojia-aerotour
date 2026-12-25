# 云游珞珈 · 闭合航线仿真实验

## 结论

在六处地标中勾选 2 至 6 处，穷举 57 种需求，每种需求计一次。与固定全览相比，定制路线平均少飞 **1,218.8 m**，少用 **200.8 s**，节省 **9.60 Wh**，均覆盖全部勾选点。固定全览的耗电占额定容量 51.84%，定制任务平均占 35.84%，相差 16.00 个百分点。

| 勾选数 | 组合数 | 定制航程 m | 定制耗时 s | 定制能耗 Wh | 航程降低 | 耗时降低 | 能耗降低 |
|---|---:|---:|---:|---:|---:|---:|---:|
| 2 | 15 | 2722.1 | 375.7 | 17.51 | 38.51% | 43.05% | 43.71% |
| 3 | 20 | 3140.6 | 445.7 | 20.86 | 29.06% | 32.43% | 32.92% |
| 4 | 15 | 3482.7 | 506.2 | 23.78 | 21.33% | 23.26% | 23.55% |
| 5 | 6 | 3806.9 | 564.4 | 26.59 | 14.01% | 14.44% | 14.50% |
| 6 | 1 | 4142.2 | 624.0 | 29.47 | 6.43% | 5.40% | 5.25% |
| 全部组合 | 57 | 3208.2 | 458.8 | 21.50 | 27.53% | 30.44% | 30.87% |
| 固定全览 | 每组相同 | 4427.0 | 659.6 | 31.10 | — | — | — |

**解释收益时要区分两件事。** 定制模式跳过未选点的访问、环绕和拍照，也优化了访问顺序。以仅删去未选点并保持原顺序的航线为对照，同一组选点重新排序后，57 个组合的平均航程降幅为 1.83%，平均耗时降幅为 1.60%，平均能耗降幅为 1.57%。这些降幅的分母因任务而异，不能从全览降幅直接相减来精确分解贡献。全选六点时，两种策略的拍摄工作量一致，重新排序仍节约约 285 m 和 35.6 s。

![航线图，三点任务从起降点到武大牌坊、行政楼、老图书馆再返航，绕开两处模拟限制区。固定全览还访问万林、樱花大道和凌波门。](../experiments/output/route_comparison.png)

图 1 选取武大牌坊、行政楼、老图书馆作为固定的三点示例。地图北向上，棕色虚线为全览，蓝色实线为定制，访问重合处采用定制点符号。路线图只表示平面几何。建筑轮廓是位置参照。图示的两处模拟区域不代表校方或监管部门发布的规定。

![三联柱图，对应航程、耗时和能耗。定制均值随勾选数递增。相同勾选数下各组合仍有显著的数值差异。](../experiments/output/metrics_comparison.png)

图 2 每个空心点为一项定制任务。柱高为该组算术均值。57 组穷举结果构成此设定的有限全集，同一地图与地标反复使用，没有采样误差的独立重复试验依据。因此只报告描述性结果，不添加显著性检验或置信区间。

## 可复现方法

1. Python 读取 [whu_pois.json](../data/whu_pois.json) 并枚举组合，经 [Node 桥接脚本](../experiments/evaluate.cjs) 调用实际编译的 [TypeScript 核心](../src/core/index.ts)。三组使用相同的地标、起降点、限制区、模拟高度、相机停留和飞行模型。
2. 固定基线按武大牌坊、万林艺术博物馆、行政楼、樱花大道、老图书馆、凌波门顺序全览。控制组过滤掉未选地标，保留此顺序。按需方案先用最近邻求闭合 TSP 初解，经 2-opt 反转子路径，再对最多九点的小任务做分支限界搜索。六点全选另用 720 种访问排列验证。最优性只覆盖既定航段成本下的访问顺序。
3. 用起降点处 WGS84 椭球曲率半径建立局部米制坐标。各点从东侧进入半径 12 m 的圆周并在同一处结束。航段端点取环绕入口。可见图以多边形顶点外 13 m 的八方向候选点为节点，Dijkstra 寻路，线段及完整环绕圆盘预留 5 m。检查平滑后的每条弦，出现冲突则降低曲率，最终可退回安全折线。该离散方法不保证任意复杂地图的完备性。镜头曲线在替代场景中独立插值。
4. 等高巡航与返航速度 8 m/s、功率 165 W，环绕速度 3 m/s、功率 185 W。每点另悬停 2 s，功率 175 W。额定容量取 60 Wh。设往返平移路径总长为 L、访问点数为 n，圆周总长 C = 2π × 12 × n。总距离为 L+C，秒数为 L/8+C/3+2n，耗电 Wh 为 (165L/8+185C/3+175×2n)/3600。覆盖率以已访问需求点数除以勾选数。
5. 对每个组合，降幅为 100 × (1 − 定制值 / 对照值)。按组合等权取平均，不把五个组均值等权合并。固定全览在所有组合中相同。限于教学仿真，功率和电池参数是显式假设，未拟合特定机型。未模拟起降爬升、风场、动力学转弯、建筑避障、链路或电池衰减。输出不能直接用于真机任务。

## 产物和溯源

- [明细 CSV](../experiments/output/benchmark_results.csv) 中 `fixed_`、`retained_`、`custom_` 分别表示全览、过滤保序、定制。`savingPct_` 为相对全览的降幅，`reorderPct_` 为相对保序的降幅，`detours` 表示额外绕飞控制点数。文件为带 BOM 的 UTF-8。
- [汇总 JSON](../experiments/output/summary.json) 含各组范围、版本、输出尺寸与哈希。`all` 为 57 组，`proper` 为 2–5 点的 56 组。[示例图源数据](../experiments/output/route_example.json) 采用东、北米制平面坐标。[真实样片评分](../experiments/output/sample_scores.json) 与路线实验分开计算。
- [模型来源](https://huggingface.co/datasets/mofashaoye/3dgs) 的数据卡标注 MIT。大卷缓存了原始 PLY 的连续空间块，源文件共 6,082,612 点。使用字节范围 0–275,999,999，按 248 B/点保留完整的 1,112,897 条顶点记录，重写片区头部并校验 SHA-256。优先考察的 [CityGaussianV2](https://huggingface.co/TeslaYang123/CityGaussianV2/tree/main) 仅有大型检查点压缩包，因此选择可直接读取的校园模型，无须登录和重训。
- [预处理脚本](../scripts/prepare_scene.py) 固定随机种子 810，通过两端水平覆盖面积推断法向符号，RANSAC 加最小二乘拟合近水平地面。先按各轴 2%–98% 估计拟合集，再在 X、Z 以及相对地面高度加 0.17 倍 X 偏移的斜向高度轴上作最终 2%–98% 裁切，以保留中央低洼水面。斜向量只用于筛选，渲染坐标保持刚性旋转与等比缩放。裁切后 990,815 点，以不透明度乘两大尺度乘积的 0.42 次方排序，尺度乘积在 94% 分位封顶，保留前 600,000 点。选点综合屋顶高度、色彩、局部密度、邻域覆盖和锚点间距。
- [视角检查](view_audit.json) 用独立 CPU 高斯投影逐像素合成，每点每 45° 渲染一次，中心 40% 宽高矩形内平均不透明度最低 92.42%，整幅最低 86.19%。这是空景筛查。局部屋顶、水面和场景边缘仍会有重建模糊或缺面。实际浏览器 FPS 取决于前端排序、分辨率和硬件。
- [Sheffield Cross 样片](https://github.com/pierotofy/drone_dataset_sheffield_cross) 来自 [OpenDroneMap 示例目录](https://github.com/OpenDroneMap/ODMdata)，保留 5 张原始 DJI JPEG 和[仓库许可](../public/sample_aerial/LICENSE.txt)。地理数据来自 [© OpenStreetMap 贡献者](https://www.openstreetmap.org/copyright)，地图提取遵循 ODbL。海拔源自 [Mapzen Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) 的 N30E114 一角秒瓦片，2026-12-25 读取，详见[数据署名](https://github.com/tilezen/joerd/blob/master/docs/attribution.md)。讲解参考武汉大学[校园建筑介绍](https://news.whu.edu.cn/info/1017/46849.htm)与[校史回忆](https://news.whu.edu.cn/info/1521/435847.htm)。
- 图形设计与查验参考 Kassis, T., Agarwal, V., He, Y., Patel, D., & Brueckner, A. M. (2026). [Scientific Agent Skills: A Library of Procedural Knowledge for Research Agents](https://doi.org/10.48550/arXiv.2609.00065), arXiv:2609.00065。采用通用科研图形规范，未针对特定期刊排版。

## 复跑

在项目根目录执行下列命令。当前机器已准备 Node 20、TypeScript 5.8.3、Python 3.10、Noto Sans CJK SC 和系统依赖。原始数据、分块下载和独立 plyfile 包位于 `/media/px4/314fb881-e365-4fe9-8a89-1602c27701ab/fumeng/luojia-aerotour-cache`，可用 `LUOJIA_CACHE` 覆盖。运行实验只需已交付的 JSON 和核心库。

```bash
npm --prefix tests test
python3 experiments/run_benchmark.py
# 一次复跑测试、照片打分、仿真和一致性核查
bash scripts/verify.sh
# 重新构建资产时，先跑下行，再执行 verify.sh
bash scripts/rebuild_assets.sh
```

新机器先安装 Python 3.10 环境和 [Python 依赖](../scripts/requirements.txt)，在 Ubuntu 配置 fontconfig、fonts-noto-cjk、g++ 和 libeigen3-dev，执行 `npm --prefix tests ci`。数据下载只访问公开资源，复跑优先使用缓存。无缓存时 OpenStreetMap API 可能返回更新的地图，复现本次数字优先使用项目附带的数据快照。脚本会覆盖对应的生成文件。
