# 云游珞珈 · 数据与算法契约 v1

面向 Antigravity 和课程实训。共享入口为 [src/core/index.ts](../src/core/index.ts)，字段类型以 [types.ts](../src/core/types.ts) 为准。库只使用 TypeScript 和浏览器标准类型，无 UI、网络请求或运行时第三方依赖。所有几何数组都是普通数组，可以序列化。

**界面请明确区分三份资料。** 武大坐标用于地图，南京大学仙林校区局部用于虚拟镜头，Sheffield Cross 是独立的实训样片。地图和模型仅按 `id` 对应，没有地理配准。所有空域、起降点和飞行参数仅供仿真。

## 接入顺序

| 内容 | 读取方式 | 关键约定 |
|---|---|---|
| [地标和空域](../data/whu_pois.json) | 工程内 JSON 导入，类型 `CampusData` | `data` 位于项目根目录，可用 Vite 的 JSON 导入。无须复制至 public |
| [模型清单](../public/models/manifest.json) | `GET /models/manifest.json`，类型 `SceneManifest` | 核对 `sha256 === campus.modelSha256` 后加载 `url` |
| [模型](../public/models/scene.splat) | `GET /models/scene.splat` | 二进制 32 B/点，原样加载，禁止再自动居中、翻转或缩放 |
| [原始样片索引](../public/sample_aerial/index.json) | `GET /sample_aerial/index.json`，类型 `SampleIndex` | 按需读取 `images[].url`，注意大写 `.JPG`。原图保留 EXIF，含位置和采集时间 |
| [地图上下文](../data/context.geojson) | 可选，GeoJSON FeatureCollection | `properties.kind` 为 building、road 或 water。标明 © OpenStreetMap contributors 和 [ODbL](https://www.openstreetmap.org/copyright) |

子路径部署时将表内站点根路径改为应用的公共基址。以下例子假设调用文件位于 `src/`，构建工具支持 JSON 导入。静态导入的 JSON 数组会被推断为 `number[]`，在数据边界统一断言为元组。不要把未经校验的任意外部 JSON 直接断言为可信配置。

```ts
import raw from '../data/whu_pois.json'
import { planFixed, planCustom, computeTelemetry, generateTrajectory, toGeo } from './core'
import type { CampusData, SceneManifest } from './core'

const campus = raw as CampusData
const manifest: SceneManifest = await (await fetch('/models/manifest.json')).json()
if (manifest.sha256 !== campus.modelSha256) throw new Error('模型与锚点版本不一致')
const ids = ['gate', 'admin', 'library']
const fixed = planFixed(campus, ids)
const custom = planCustom(campus, ids)
const comparison = [fixed, custom].map(p => computeTelemetry(p))
const frames = generateTrajectory(custom, 30)
const location = toGeo(frames[0].mapPos, campus.home)
```

## 场景与地图

- `scene.splat` 的每条记录依次为 3 个小端 float32 位置、3 个正值 float32 尺度、4 个 uint8 RGBA、4 个 uint8 四元数分量（w,x,y,z）。四元数按 `(byte-128)/128` 解码后归一化。颜色保留球谐直流项，牺牲了随视角变化的高阶项。文件已按重要性排序。
- `cameraUp=[0,1,0]`，右手系。先使用 `initialView.pos/lookAt/fov`，垂直视场角 50°，近远裁剪可从 0.02 / 100 起调。`bounds.min/max` 为高斯中心实际极值，`center` 为包围盒中点，`radius` 为盒对角线的一半。锚点在盒内，空中相机允许高于最高屋顶。参考[初始视角](scene_preview.jpg)和[环绕检查图](anchor_views.jpg)。清单的 `preprocessing` 保留源坐标系的主平面、裁切范围和变换。
- `scenePos` 是屋面附近真实高斯中心。观察目标是 `scenePos + lookAtOffset`，环绕相机位置是 `scenePos + [orbitRadius·cos θ, orbitHeight, orbitRadius·sin θ]`。这些量均以场景单位表示。`nearbyGaussians` 记录候选中心平面半径 0.8 内的高斯数量。
- `home.lng/lat` 和 `pois[].lng/lat` 为 WGS84 十进制度。多边形 `polygon` 的点为 `[lng,lat]`，首尾隐式闭合。在线底图若采用其他坐标系，请在显示层统一转换所有点和区域。`elevation` 是地形栅格插值海拔（米），可能含建筑、树冠影响。来源与计算方式见 [geo_sources.json](../data/geo_sources.json)。
- `mapPos`、`Leg.path`、`Leg.waypoints` 以起降点为平面原点，分别为 `[向东米数,模拟海拔米数,向南米数]`。二维图的横纵轴取 `[x,-z]`。`physicalOrbitRadiusM=12`。限制区按 `NO_FLY` 或 `HEIGHT_LIMIT` 区分，后者仅在 `flightAltitudeM > maxAltitudeM` 时激活。该示例采用 108 m 等高飞行，80 m 限高区也执行绕飞。
- 地标 ID 依次对应 `gate` 武大牌坊、`sakura` 樱花大道、`library` 老图书馆、`admin` 行政楼、`wanlin` 万林艺术博物馆、`lingbo` 凌波门。主题筛选用 `poi.themes.includes(theme)`，支持樱花经典线和民国建筑线。`narration` 在到站首次进入 ORBIT 时触发一次，`narrationSeconds` 按含标点每秒 4 字估时，无预录音轨。

## 完整导出签名

```ts
planFixed(data: CampusData, selected?: readonly string[]): Plan
planCustom(data: CampusData, selected: readonly string[]): Plan
generateTrajectory(plan: Plan, fps?: number, model?: FlightModel): CameraFrame[]
computeTelemetry(plan: Plan, model?: FlightModel): Telemetry
evaluatePhoto(image: ImageData): PhotoScore
DEFAULT_FLIGHT: Readonly<FlightModel>

toLocal(point: GeoPoint, origin: GeoPoint, altitudeM: number): Vec3
toGeo(p: Vec3, origin: GeoPoint): GeoPoint
activePolygons(data: CampusData): Vec3[][]
segmentIntersectsPolygon(a: Vec3, b: Vec3, poly: Vec3[], margin?: number): boolean
detour(start: Vec3, end: Vec3, zones: Vec3[][]): Vec3[]
catmullRom(a: Vec3, b: Vec3, c: Vec3, d: Vec3, t: number): Vec3
```

`planFixed` 总走 `fixedOrder`，传入选点只改变需求覆盖的分母。`planCustom` 仅访问勾选 ID，每点一次。空列表、未知 ID、非法速度或不可行绕飞会抛出异常，重复 ID 去重。`order` 不含起降点，`legs` 从 home 出发并以 RTH 回到 home，起降点用 `null` 表示。`waypoints` 包含绕飞控制点，`path` 是检查过的巡航或返航折线，不含圆周。调用方可按帧的 `mapPos` 画完整地图动态轨迹。两种方案共用地理坐标、缓冲、半径、速度与功率。

| 阶段 | 时序及使用方式 |
|---|---|
| CRUISE | 飞向 `poiId`。相机沿三维 Catmull–Rom 曲线抬升再接近目标，地图按平滑路径弧长前进 |
| ORBIT | 正东侧起拍，完整 360°，目标固定。最后与首帧同向的 2π 姿态由下一阶段首帧共享 |
| CAPTURE | 保持 2 秒。仅阶段切入时保存一次，以免连续截取重复照片 |
| RTH | `poiId=null`，地图返回起点、相机恢复清单初始视角 |

`t` 是任务开始以来的秒数，按阶段等分采样，默认 30 fps，允许 1–240。按时间戳查找与插值，避免用帧序号推算时间。相机使用 `pos` 和 `lookAt`，仅地图使用 `mapPos`。`pitch` 为向下负的俯仰角，`yaw` 以场景 −Z 为 0°、+X 为 90°，范围 [0,360)，跨零插值取最短角差。场景偏航不表示地理航向。时间倍率只作用于播放时钟。拟合曲线时 `catmullRom` 的 t 在 [0,1] 之间，经过 b、c。几何检测仅看 XZ 平面，边界接触和内部线段都算相交，默认 margin 为 0 m，规划器另留 5 m。`detour` 接收已经过滤高度的区域。

## 指标与计分

`computeTelemetry` 与 `generateTrajectory` 若覆写机型，需要传入同一份配置。`cruiseM/cruiseS` 包含返航，`orbitM/orbitS` 汇总全部完整圆周，`captureS` 为总悬停时间。`distanceM` 和 `durationS` 是总值。`energyWh` 为分段功率乘时长再除以 3600，`batteryPct` 为耗电占额定容量的百分数，可超过 100。`coveragePct` 是访问的需求点占需求总数的百分比，`campusCoveragePct` 的分母为全部六个地标。

`evaluatePhoto` 直接接收 `CanvasRenderingContext2D.getImageData` 的返回值。`laplacianVariance` 保留原值，`sharpness`、`exposure`、`composition` 和 `total` 均为 0–100 分。亮度取 Rec.709 系数，透明像素按黑底处理。清晰度取四邻域 Laplacian 方差 V 并映射为 `100 V/(V+120)`。曝光按均值偏离中灰程度及暗部/亮部截断比例扣分。构图用梯度能量重心到最近三分交点的归一化距离，采用标准差 0.17 的高斯衰减。无边缘时构图记零。总分权重为 45%、30%、25%。这是实训启发式评分，受尺寸与纹理影响，比较同分辨率画面更合适。

复现实验及局限见 [实验说明](EXPERIMENTS.md)。
