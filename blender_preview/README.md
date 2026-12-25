# 云游珞珈 · 武大全景 GLB

本目录存放 3 张从交付 GLB 重新导入 Blender 3.0.1 后生成的 EEVEE 预览。每张 1920 × 1200，64 次采样。为保留基线，未写入 docs 目录。模型、元数据、渲染器均可独立使用，无需保存 .blend 副本。

## 建筑立面颜色与材质

[旧版](facades_before.jpg) 与 [新版](facades_after.jpg) 从同一机位观察老斋舍、老图书馆，均用 EEVEE 渲染 48 次采样、1440 × 900。下方树木对照图保留上一阶段的旧版建筑材质。

新版从 LAS 点格式 3 和 8 的 16 位 RGB 通道读取有效高 8 位。先筛选靠近墙面的点，剔除明显植被、过曝和深暗异常值，再按 12.5 厘米体素聚合。对各立面估计垂直平面偏移，以置信度加权的颜色场和同建筑色样推断局部底色。2,903 个采样区域中有 2,822 个取得有效色样。329 栋建筑中有 327 栋至少一个区域取得 20 个有效样本。其余以同类基色补齐。

以各面面积加权，约 17.1% 的立面网格有直接颜色观测。这是投影采样密度，不代表立面测绘精度。清单的 facadeRGB.buildingReferenceSRGB 是按 OSM 编号汇总的材料参考色，已做曝光约束。窗格、门扇、石材纹路、风化和投影细节是程序重建。坡屋顶增加独立法线纹理，正射影像字节不变。材质和纹理内嵌于 GLB，Three.js r169 原生支持所用 KHR_mesh_quantization 和 KHR_materials_unlit。无需额外解码器。

## 树木近景对比

[旧版](trees_before.jpg) 与 [新版](trees_after.jpg) 采用同一台相机、相同灯光和 32 次 EEVEE 采样。两次渲染都直接导入对应的 GLB。全校共 9,425 株树，10 个景点周围 85 米内的 1,068 株增加了分叉和外围枝叶。树位和树高由点云与正射图估计。树冠采用多方向透明叶片贴图和弯曲的顶面，树皮为程序纹理，地形中另有树影。枝叶图集来自 AI 生成的 data/whu_foliage_atlas.png，不能据此识别真实树种、判断开花情况或统计实地树木数量。极低空侧穿树冠仍可能看到贴片交界。

保留 Canopy 的 KHR_materials_unlit、双面、顶点色及 alphaMode MASK 设置。贴图已内嵌，GLTFLoader 默认处理，不需要前端增加树木绘制逻辑。建议通过清单里的 sha256 更新缓存。林间视角复测时在检查脚本的 GLB 路径参数后添加 --low。

## 给 Antigravity 的接入约定

- 用 GLTFLoader 载入 `/models/whu_campus_blender_full.glb`，同时读取同名 `.json`。只挂载一次根节点，保持原点、旋转和缩放，不再重置包围盒中心。旧版局部 rmesh、点云、底图均不需要叠加。
- Three.js 使用 +X 东、+Y 上、−Z 北，1 单位等于 50 米。换算为 `[(E−534450)/50, (H−20)/50, (3380050−N)/50]`。水平范围为 x ∈ [−14,14.6] 和 z ∈ [−12.6,11.6]。使用清单的 `initialView` 建立透视相机，fov 是垂直角度。画幅窄于 16∶9 时根据 bounds 调远机位。
- 材质使用 GLB 自带法线、sRGB 颜色贴图、线性顶点色和八向地平线遮蔽，建议搭配半球光与一盏方向光。不要对材质二次 Gamma 处理。测试灯光和相机参数见 `scripts/check_whu_glb.cjs`。
- 导航使用 `pois[].scenePos` 或同名 `POI_<id>` 空节点，与原始数据逐项对应。标签引线的根部使用 `surfaceScenePos`，标签投影用 `labelScenePos`，它沿 +Y 高出表面 0.30 米。不要再叠加现有的 0.28 世界单位偏移。文字留白建议用屏幕像素实现。
- `sourceMinusSurfaceM` 为原始高度减去 GLB 向下射线命中的首个几何表面（含双面树冠）的高度。负值表示被模型遮挡，正值表示悬空。最大绝对值为 18.742 米。`maxPOIErrorM` 仅度量导出节点相对输入 scenePos 的坐标误差。`maxGeodeticRoundTripM` 通过 GK114 和 measuredRoofElevation 复核，不代表测绘精度。
- 本地 OSM 同名建筑与部分原始目标位置存在差异。选用 `mappedBuilding.labelScenePos` 可把老斋舍、理学楼、宋卿体育馆的标签分别移至对应楼体。它们和原始点的水平距离约为 33.84、241.69、534.53 米。仅在确实要跟随建筑时使用，切换后镜头中心也应同步更新。原数据与路线均未被覆盖。

## 数据和局限

输入为四份只读 LAS、原始 4K 正射影像及范围 JSON、真实 POI、两份本地 OSM XML、context.geojson 和 whu_blender_osm.json。后者保留原有本地 OSM 缓存提取的内环、标签及湖岸等要素。建筑与湖岸轮廓来源为 [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright)，按 ODbL 1.0 署名。

四号 LAS 的北界位于目标南界以南，只读文件头即可排除。其余文件流式统计高程，保留 1 米栅格分位数。插值形成连续 5 米地形，并对操场、台地和水面单独约束。东湖水面依据岸边步道高程估算，栈桥在正射边界处截断。地形和建筑屋面使用同一份内嵌 JPEG。树冠颜色按正射影像调节。窗拱、屋脊、部分立面、栏杆及树形为简化重建，不能作为实测建筑模型。LAS RGB 仅用于建筑立面取色，未把原始散点混入屋顶或地形。

## 复现

本机已有 NumPy、SciPy、OpenCV、Pillow、Noto Serif CJK、Blender 及可用的图形会话。命令在项目根目录运行。脚本默认从大容量卷 whu-blender-work/wheels 读取离线依赖，临时安装至工作卷，完成后清理。可通过 WHU_WORK 指定含 wheels 目录的工作卷，或通过 WHU_DEPS 指定已安装 shapely==2.0.7 与 mapbox-earcut==1.0.3 的 Python 3.10 依赖目录。脚本最终调用 /usr/bin/blender --background --python。

```bash
bash scripts/rebuild_whu_campus.sh
```

默认在 /dev/shm 中计算派生栅格，构建后自动清除。--render-only 只重绘已有 GLB，--skip-render 只构建和验证。--cache 指定 whu_lidar.py 输出的高程栅格，--walls 指定 whu_wall_rgb.py 输出的立面色彩栅格。只应复用同一套输入数据、建筑轮廓与面顺序下的派生栅格。验证器检查实际二进制中的顶点、法线、索引、UV、原始 JPEG 字节、网格连续性、边界、锚点和表面交点。

可选的 GPU 复测依赖已安装的 Google Chrome 和工程内 Three.js。临时安装 puppeteer-core 后，使用 `NODE_PATH=<临时目录>/node_modules node scripts/check_whu_glb.cjs`。测试使用独立空白页面，本地拦截所有资源，预热 30 帧，统计旋转场景的 180 个帧间隔。它不包含完整网站、航线、标签或其他界面负载。`validation.json` 记录本次模型哈希、测试和预览校验结果。原始脚本 `bash scripts/verify.sh` 会重写测试及报告，已在哈希核对过的独立副本中执行。
