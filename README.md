# 天坑净眸

在一台电脑上运行的喀斯特天坑固废智能巡护系统。Python 负责本地服务、图像处理、模型接口、网格估量、档案和导出。浏览器通过同一台机器上的服务查看三维模型与影像，不需要安装 Node.js。界面采用原生 JavaScript、Three.js 和 CesiumJS。前端组件、图标、字体、演示数据均在包内。

## 1. 快速启动

### Windows 10 / 11

1. 先完整解压到普通可写目录，例如 D:\KarstPatrol。不要双击 web/index.html。
2. 推荐安装 [Python 3.11.9 的 Windows x64 版](https://www.python.org/downloads/release/python-3119/)，保留 pip、venv 和 Python Launcher。已安装其他 3.11 x64 小版本也可先试。
3. 双击 **start.bat**。脚本优先使用 py -3.11，找不到时使用 python。检测到 3.11 x64 后从 wheels 安装依赖。离线包未包含 Python 解释器。使用 3.12 时脚本通过 pip 在线安装。
4. 访问 [本机巡护平台](http://127.0.0.1:8765/)，推荐新版 Edge 或 Chrome 并启用硬件加速。运行时请保留控制台，按 Ctrl+C 停止。

如果希望在 PyCharm 启动，将项目根目录设为工作目录，解释器选择 .venv/Scripts/python.exe，运行 run.py。使用控制台手动安装的命令如下。

~~~powershell
py -3.11 -m venv .venv
.\.venv\Scripts\python.exe -m pip install --no-index --find-links=wheels -r requirements.txt
.\.venv\Scripts\python.exe run.py
~~~

### Linux / macOS

建议 Python 3.11 或 3.12，首次安装需能访问 PyPI。进入项目根目录。

~~~sh
sh start.sh
~~~

也可创建虚拟环境后使用 python -m pip install -r requirements.txt 和 python run.py。Linux 缺少 venv 时先安装对应 Python 版本的 venv 组件。默认监听 127.0.0.1。端口占用可运行 python run.py --port 8766。服务器环境需关闭自动打开浏览器时，增加 --no-browser。

## 2. 先试一遍完整流程

演示场景 **DEMO / 青岚天坑** 是程序生成的合成教学样本。初查模型和图片体现两个位置。A、B 是同一处目标的不同视角，C 是另一处。D 是复查图。预置检测框属于教学标注，不能作为模型成绩。所有现场资料请放在其他编号下。

1. 打开 2026-05-08。拖动模型旋转，滚轮缩放，右键平移。点三维标记可切换证据图。左上模型下拉框可改看 KML 和点云。
2. 选择第二张 02_B.jpg，点「复核」，选择「确认」，在关联列表选择 W-001。现在问题数仍为 2，W-001 有两张证据。若需要拆分，复核该框并选择新建问题。
3. 在「影像识别」里选择 01_A.jpg，点击该图已确认框下的「射线投影」。校核返回候选位置后再保存。此例仅 A 有标定相机。普通影像可在「三维核查」中点击「落点」，再点模型表面。
4. 选择 W-001，点「估量」。表面选 surface.csv，底面选 base.csv。保留预置多边形，步长 0.1 m，高程容差 0.05 m。核实教学条件后试算。已知面积 8 m²，正高差 0.30 m，期望 2.4 m³。也可以清空后自己圈选，或在精确顶点框输入 [[-4,0],[0,0],[0,2],[-4,2]]。W-002 没有关联的实测底面，不能把 W-001 的几何文件拿去给 W-002 估量。
5. 点右上角操作人，设置记录姓名。打开「处置复查」，点问题详情，先派单。再次打开选择「提交处置」填写凭证编号，最后选择「通过」并指定 2026-05-21 的 04_D.jpg，核实可见性后提交。也可退回或要求补拍。
6. 点「导出档案」。PDF 含证据图，Excel 含主档、任务、影像、识别、修订、工单，JSON 留存结构化记录和原图索引。文件同时写入 outputs。所有导出覆盖当前天坑的全部批次。

## 3. 自己的数据放在哪里

只要照片就可建立任务。空目录默认忽略。可先把 TK-001 和日期改成实际编号，也可在「数据管理」里新建，程序自动建好目录。编号使用中英文、数字、短横线、下划线，最多 64 字。日期目录务必用 YYYY-MM-DD，单日多架次可用 YYYY-MM-DD-01、YYYY-MM-DD-02。复查任务按编号字典顺序判断先后。首次导入后不要改天坑或任务目录名，避免切断历史关联。

| 相对于项目根目录的路径 | 放置内容 |
|---|---|
| data/TK-001/2026-01-01/images/ | 巡检原片，JPG、JPEG、PNG、WebP、普通 TIFF。允许多层子目录，建议一批一架次 |
| data/TK-001/2026-01-01/models/ | 完整 3D Tiles 文件树、OBJ 与 MTL 及贴图，或 PLY、GLB、glTF |
| data/TK-001/2026-01-01/kml/ | KML 或 KMZ 作业区、航迹、点位 |
| data/TK-001/2026-01-01/geometry/ | 当期和底面公制点云或三角网格。推荐 surface.las 与 base.las，也可使用 XYZ、CSV、PLY 或 OBJ |
| data/TK-001/2026-01-01/AT/ | 空三成果、相机参数及质量报告 |
| data/TK-001/2026-02-01/images/ | 同坑后续复查原片，可自行增加相同的其他子目录 |
| weights/best.pt | 可选的自训练固废检测模型 |
| work/ | 自动生成的 SQLite 数据库和本地缩略图 |
| outputs/ | 自动导出的报告、表格和 JSON |

文件复制完成后点「数据管理 → 扫描 data 目录」。初次扫描要计算 SHA-256、读取 EXIF、评估清晰度，大批量照片请等待。图片可以通过页面上传，模型和点云请直接复制。上传不覆盖同名文件。内容完全相同的照片在同一批次只记一次。已修改的照片会形成新索引，原证据从磁盘移走后仅保留历史文字及索引。原件和模型按批次归档，**避免覆盖或修改已归档批次的文件**。

首次建档可在 data/TK-001/pit.json 提供名称、区域、管护单位和备注。也可在「一坑一档」中编辑，已建立的主档以 SQLite 为准。

~~~json
{"title":"天坑实际名称","region":"调查区域","owner":"管护单位","note":"采集范围及使用授权"}
~~~

每个批次可选 mission.json，重新扫描后更新。示例字段如下。

~~~json
{"note":"坑底初查，西侧被植被遮挡","device":"请填实际机型","crs":"请填实际坐标系和高程基准"}
~~~

## 4. 模型与空间定位

大疆智图负责重建，本项目读取导出成果，不包含飞控和三维重建引擎。建议智图导出原始照片、三维模型、点云、空三及质量报告。先在小区域核对尺度，核查坑顶、岩壁、坑底的可见范围。

- **3D Tiles** 使用 CesiumJS 从本机读取 tileset.json 与 B3DM 等资源。保留目录层级、相对路径和原有文件名。用同一任务的本地文件，避免指向云端资源。关闭底图和地球表面以便观看坑底。局部无地理配准的网格更适合 OBJ。单个 B3DM 缺少索引时无法直接打开。
- **OBJ** 推荐使用同名 MTL 与相对路径纹理。优先按同名匹配，缺少同名时尝试同目录首个 MTL。网格按 Z 轴向上。GLB 和 glTF 按常规 Y 向上转为 Z 向上显示，不支持需要另行配置解码器的压缩资源。超大模型先在智图输出 3D Tiles。OSGB 请先转换。
- **KML / KMZ** 读取点、线、多边形外环并在离线经纬度平面独立显示，可拖移缩放。Model 元素解析为资源引用，关联的 DAE 等需先转换并放入 models。不做地形自动贴合或不同坐标系的盲目叠加。仅凭 KML 不能推算方量。
- **人工定位** 原片 GPS 表示拍摄位置。先复核目标，再在对应初查批次的模型上选点。OBJ / PLY 记录网格坐标，点云记录源 XYZ，3D Tiles 记录场景世界坐标，KML 记录经纬度与占位高度 0。同一问题只在已绑定的模型上显示锚点。
- **几何定位** 需要同坐标网格与匹配的真实相机。切换「三维核查」至目标网格，再在「影像识别」中选已确认框的「射线投影」。程序对框中心及四周共五点校正畸变并求网格交点，显示命中数和相对中心的最大偏离。人工检查遮挡与其他视角后决定是否保存。不以空间距离自动合并邻近堆体。

若有 BlocksExchange.xml，可使用随附转换工具，具体约定参见 [相机转换及算法说明](docs/geometry.md)。

## 5. 识别方式与数据权限

**离线使用** 可以手工框选目标、重画框、排除、改类和关联同一处堆体。本地色斑筛查是 OpenCV 的 HSV 阈值与轮廓算法，只能辅助找显眼的人工色块。石头、鲜花和其他自然物可能误报，灰色固废会漏报。预置教学框与新产生的候选分别保存。

**千问视觉识别** 在项目根目录复制 .env.example 为 .env。Windows 可在 PowerShell 执行下列命令，已有配置时直接编辑已有文件。

~~~powershell
Copy-Item -LiteralPath .env.example -Destination .env
notepad .env
~~~

填写自己的 DASHSCOPE_API_KEY，核对 QWEN_BASE_URL 与账号地域、业务空间相符，模型默认 qwen3-vl-plus。关闭程序再启动。「智能识别」选择当前或整批、全图或分片。确认数据允许上云及费用后才会提交。全图最长边压缩到 2048 像素以内，切片窗口为 1024 像素、步长 819 像素。上传时不附 EXIF 和文件路径，但像素内容仍可能包含敏感信息，请事先脱敏。密钥仅由 Python 后端读取，不要随项目转发。

模型需符合 OpenAI 兼容 chat/completions 及 Qwen3-VL 相对坐标约定。接口按 0 至 999 还原到原图，带切片偏移与同类重复框抑制。千问提示词按固废类别（塑料包装、袋装混合堆、建筑碎料、金属废物、大件废物、疑似容器、未知固废）分别要求独立的 bbox：同一区域混杂多种垃圾时按类别拆框，每个框只标一种垃圾；前端页面、标注图和 PDF/Excel 证据图按类别使用不同颜色的边框和图例。无法判读及接口失败会注明。缓存键包含图像内容、模型、请求地址、提示词和切片范围。重复提交相同参数会使用缓存。未安装 API 密钥不能在线调用，网络错误不会生成虚假识别结果。真实识别率需用你们自己的独立标注数据验证。

**本地 YOLO** 为可选扩展，需要可信的自训练固废检测权重 weights/best.pt。进入项目虚拟环境安装 ultralytics，首次安装需联网并可能引入较大的计算依赖。建议先复制独立环境验证版本，勿在比赛前改动已验证的运行环境。未附训练权重，也未实测第三方模型。仅加载来源可信的权重。

## 6. 运行维护

- 系统为本机单用户工具，操作人用于记录，不具有身份认证功能。不要用 0.0.0.0 部署到公网。原图、缩略图、模型、识别缓存、档案及导出可能有敏感信息，均须按实际授权保管。
- 关闭服务后备份 data、work、outputs，迁移时重新创建虚拟环境，不要搬运旧 .venv。保留 work/patrol.sqlite3 才能保留工单、人工修订和测量历史。压缩包不带用户数据库，首次启动自动创建。
- 页面空白请确认使用 http 地址、已开启 WebGL 2 并检查浏览器硬件加速。瓦片缺失时先看「一坑一档 → 成果核查」，再核对模型的相对引用和本地文件。Windows 若提示 DLL 缺失，请核对 64 位 Python 和 Microsoft Visual C++ x64 运行库。
- 测试请在项目根目录运行 python -m unittest discover -s tests -v。测试只使用临时目录内的 DEMO 副本。不要在实测数据目录运行生成示例脚本，tools/create_demo.py 专门重建保留目录 DEMO。
- 开发入口为 run.py 和 app/server.py。app/ingest.py 负责扫描，detect.py 负责识别，geometry.py 负责几何，records.py 和 store.py 负责档案及状态，report.py 负责导出。web/ 下为浏览器端代码。详见 [验证记录](docs/verification.md)。

## 技术参考

[智图成果目录](https://repair.dji.com/help/content?customId=zh-cn03400004723&lang=zh-CN&re=CN&spaceId=34)　[阿里云视觉理解](https://help.aliyun.com/zh/model-studio/vision)　[百炼 API 地址](https://help.aliyun.com/zh/model-studio/base-url)　[BlocksExchange 格式](https://docs.bentley.com/LiveContent/web/ContextCapture%20Help-v18/en/GUID-59E6CC36-F349-4DE0-A563-FFC47296A624.html)　[CloudCompare 网格体积法](https://www.cloudcompare.org/doc/wiki/index.php/2.5D_Volume)

第三方组件保留原许可。前端 CesiumJS 1.127.0、Three.js 0.175.0、Lucide 0.468.0 的许可见各自目录或 web/lucide-LICENSE。Three.js 的 GLTFLoader 本地引用路径已调整。中文报告字体采用 Noto Sans CJK SC 的 TrueType 转换子集，许可见 fonts/OFL.txt。Windows 依赖 wheels 内含各发行包的许可和元数据。
