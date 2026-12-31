# 03 · 完整项目目录树与模块职责

> 对应产出清单第 2、3 项。目录树区分前端、后端、配置、缓存、参考文档；每个目录/模块说明作用。P1 模块仅预留目录占位，MVP 不编码。

## 一、完整目录树

```
BJTU-lecture-analy/
│
├── docs/                                    # 【参考文档目录】存放全部原始参考资料与设计文档
│   ├── 00-requirements-and-product-design.md   # 原始需求文档
│   ├── 00-requirements-and-product-design.pptx  # 原始 PPT 材料
│   ├── 01-platform-feasibility-analysis.md  # 平台抓取可行性分析
│   ├── 02-architecture.md                   # 系统分层架构图
│   ├── 03-directory-structure.md            # 本文档：目录树 + 模块职责
│   ├── 04-data-model.md                     # SQLite 表设计
│   ├── 05-data-flow.md                      # 异步解析任务数据流
│   ├── 06-risk-handling.md                  # 风险代码层面处理
│   ├── 07-env-vars.md                       # 环境变量清单说明
│   ├── 08-dependencies.md                   # 依赖示例
│   ├── 09-p0-p1-roadmap.md                  # P0/P1 模块划分
│   ├── 10-mvp-implementation-plan.md        # MVP 实现计划与完成状态
│   ├── 11-summary-and-detailed-design.md    # 概要与详细设计文档
│   ├── 12-black-box-test-report.md          # 黑盒测试报告
│   ├── 13-llm-concurrency-optimization.md   # LLM 并发优化
│   └── 14-sso-qrcode-capture.md             # SSO 二维码登录方案
│
├── backend/                                 # 【后端目录】Python FastAPI
│   ├── pyproject.toml                       # uv 依赖定义（锁定版本）
│   ├── uv.lock                              # uv 锁文件（提交以保证一致）
│   ├── Dockerfile                           # 后端容器镜像
│   ├── Dockerfile.dev                       # 开发环境容器镜像（热重载）
│   ├── README.md                            # 后端启动说明
│   ├── app/
│   │   ├── __init__.py
│   │   ├── main.py                          # FastAPI 应用入口、路由挂载、CORS、异常处理
│   │   ├── config.py                        # pydantic-settings 配置加载（读 .env）
│   │   │
│   │   ├── core/                            # 【核心基础设施】横切关注点
│   │   │   ├── __init__.py
│   │   │   ├── logging.py                   # 日志配置，输出到 storage/logs
│   │   │   ├── security.py                  # JWT 签发/校验、密码哈希
│   │   │   ├── exceptions.py                # 业务异常定义 + 全局异常处理器
│   │   │   ├── concurrency.py               # 并发控制（任务级互斥锁）
│   │   │   ├── audio_lock.py                # 音频提取全局锁（同一回放不重复提取）
│   │   │   ├── rate_limit.py                # 401 限流中间件（防暴力登录）
│   │   │   └── cleanup.py                   # 视频/音频缓存自动清理策略
│   │   │
│   │   ├── security/                        # 【安全模块】API Key 加密存储
│   │   │   ├── __init__.py
│   │   │   └── crypto.py                    # 用户自定义 API Key 加密/解密
│   │   │
│   │   ├── db/                              # 【数据存储层】
│   │   │   ├── __init__.py
│   │   │   ├── base.py                      # SQLAlchemy Declarative Base
│   │   │   ├── session.py                   # 会话工厂 + get_db 依赖
│   │   │   ├── init_db.py                   # 建表 + 轻量迁移 + 初始管理员
│   │   │   └── models/                      # ORM 模型（见 docs/04-data-model.md）
│   │   │       ├── __init__.py
│   │   │       ├── user.py                  # 用户（user_id 主键）
│   │   │       ├── admin.py                 # 管理员（独立登录账号）
│   │   │       ├── course.py                # 课程
│   │   │       ├── lecture.py               # 课次回放（每节回放独立解析）
│   │   │       ├── authorization.py         # 课程授权
│   │   │       ├── task.py                  # 解析任务
│   │   │       ├── transcript.py            # 转写字幕（句级时间戳）
│   │   │       ├── keypoint.py              # 重点时间点
│   │   │       ├── summary.py               # 课程总结（分层）
│   │   │       ├── mindmap.py               # 思维导图记录（两级）
│   │   │       └── courseware_page.py       # 课件页（pHash 去重 + OCR）
│   │   │
│   │   ├── schemas/                         # 【Pydantic 请求/响应模型】
│   │   │   ├── __init__.py
│   │   │   ├── user.py / course.py / task.py
│   │   │   ├── transcript.py / keypoint.py
│   │   │   ├── summary.py / mindmap.py
│   │   │   ├── courseware_page.py           # 课件页响应模型
│   │   │   ├── platform.py                  # 平台对接响应模型
│   │   │   ├── settings.py                  # 用户自定义 API Key 设置
│   │   │   └── overview.py                  # 概览响应模型
│   │   │
│   │   ├── api/                             # 【API 路由层】
│   │   │   ├── __init__.py
│   │   │   ├── deps.py                      # 依赖注入：当前用户、课程级权限校验
│   │   │   └── v1/
│   │   │       ├── __init__.py
│   │   │       ├── router.py                # 路由聚合
│   │   │       ├── auth.py                  # 本地登录/Token（管理员）
│   │   │       ├── courses.py               # 课程回放入口（P0）
│   │   │       ├── lectures.py              # 课次回放入口
│   │   │       ├── tasks.py                 # 解析任务状态/取消/重试（P0）
│   │   │       ├── transcripts.py           # 字幕查询（P0）
│   │   │       ├── keypoints.py             # 重点时间点查询（P0）
│   │   │       ├── summaries.py             # 课程总结查询（P0）
│   │   │       ├── mindmaps.py              # 思维导图查询（P0）
│   │   │       ├── courseware.py            # 课件页查询（P0）
│   │   │       ├── platform.py              # 平台对接：SSO登录/课程同步/视频流/解析/上传
│   │   │       ├── admin.py                 # 教师/管理员：授权管理/异常处理（P0）
│   │   │       ├── health.py                 # 健康检查/最小运维页（P0）
│   │   │       ├── settings.py               # 用户自定义 API Key 设置（P0）
│   │   │       ├── chat.py                   # AI 问答（流式 SSE）
│   │   │       └── p1/                       # 【P1 占位，MVP 不编码】
│   │   │           ├── __init__.py
│   │   │           ├── terms.py             # 术语库维护（P1-01）
│   │   │           ├── review.py            # 结果校审（P1-01）
│   │   │           ├── exports.py           # 字幕/导图导出（P1-02/03）
│   │   │           ├── search.py            # 课内关键词检索（P1-05）
│   │   │           ├── notes.py             # 个人笔记/书签（P1-06）
│   │   │           └── quiz.py              # 复习题生成（P1-04）
│   │   │
│   │   ├── services/                        # 【业务服务层】编排领域逻辑
│   │   │   ├── __init__.py
│   │   │   ├── auth_service.py              # 登录/Token 签发（P0）
│   │   │   ├── course_service.py            # 课程列表/导入/元数据（P0）
│   │   │   ├── task_service.py              # 任务创建/状态/重试（P0）
│   │   │   ├── task_stream.py               # 任务 SSE 流推送
│   │   │   ├── task_progress_store.py       # 任务进度内存快照（线程安全）
│   │   │   ├── authorization_service.py     # 授权/撤回/有效期校验（P0）
│   │   │   ├── subtitle_export_service.py   # 字幕导出（SRT/VTT）
│   │   │   ├── courseware_export_service.py # 课件页导出（PDF/PPTX）
│   │   │   └── p1/                          # 【P1 占位】
│   │   │       ├── __init__.py
│   │   │       ├── term_service.py / review_service.py
│   │   │       ├── export_service.py / search_service.py
│   │   │       ├── note_service.py / quiz_service.py
│   │   │       └── feedback_service.py      # 用户反馈入口（P1-08）
│   │   │
│   │   ├── pipeline/                        # 【解析流水线】核心引擎编排
│   │   │   ├── __init__.py
│   │   │   ├── orchestrator.py              # 流水线编排：依次调用各 step
│   │   │   ├── proc_registry.py             # ffmpeg 子进程注册表（取消任务时终止进程）
│   │   │   ├── retry.py                     # 指数退避重试策略
│   │   │   ├── errors.py                    # 流水线异常定义（StepError + 错误码）
│   │   │   └── steps/                       # 流水线各阶段
│   │   │       ├── __init__.py
│   │   │       ├── metadata.py              # ① 拉取回放元数据
│   │   │       ├── download.py              # ② 视频下载（MP4/FLV/HLS）
│   │       │       ├── audio.py                 # ③ 音频提取 + afftdn 降噪（Opus 24kbps）
│   │   │       ├── asr.py                   # ④ 调用硅基流动 ASR 转写
│   │   │       ├── llm.py                   # ⑤ 调用大模型语义解析
│   │   │       ├── courseware.py            # ⑥ 课件页提取（抽帧+pHash+OCR）
│   │   │       ├── persist.py               # ⑦ 持久化结构化结果
│   │   │       └── platform_assets.py       # 平台资产处理（VTT字幕/知识点）
│   │   │
│   │   ├── integrations/                    # 【外部 API 客户端】
│   │   │   ├── __init__.py
│   │   │   ├── siliconflow_asr.py           # 硅基流动 ASR（SenseVoiceSmall）
│   │   │   ├── siliconflow_llm.py           # 硅基流动大模型（Qwen3.5-4B）
│   │   │   ├── vad_asr.py                   # 本地 ffmpeg VAD 分句 + ASR 编排
│   │   │   ├── platform.py                  # 课程平台对接（SSO登录 + API 1/2/3/6）
│   │   │   ├── cas_login.py                 # CAS 登录辅助（已弃用，保留备查）
│   │   │   ├── circuit_breaker.py           # 熔断器（平台 API 不可达时保护）
│   │   │   └── http_pool.py                 # HTTP 连接池（ASR/LLM 共享 keep-alive）
│   │   │
│   │   └── workers/                         # 【后台任务】
│   │       ├── __init__.py
│   │       └── parse_worker.py              # BackgroundTasks 入口：执行整条流水线
│   │
│   ├── tests/                               # 后端测试
│   │   ├── __init__.py / conftest.py
│   │   ├── test_api/                        # API 集成测试
│   │   ├── test_pipeline/                   # 流水线单元测试（mock 外部 API）
│   │   └── test_services/                   # 服务层测试
│   └── scripts/                             # 运维脚本
│       ├── init_db.py                       # 初始化数据库
│       ├── cleanup_cache.py                 # 手动触发缓存清理
│       ├── clear_db.py                      # 清空数据库
│       ├── db_migration.py                  # 数据库迁移脚本
│       ├── seed_admin.py                    # 创建初始管理员账号
│       ├── seed_demo.py                     # 填充演示数据
│       └── test_pipeline_local.py           # 本地流水线测试
│
├── frontend/                                # 【前端目录】React + Vite + TS
│   ├── package.json                         # npm 依赖定义
│   ├── package-lock.json                    # npm 锁文件（提交）
│   ├── tsconfig.json / vite.config.ts
│   ├── tailwind.config.js / postcss.config.js
│   ├── Dockerfile                           # 前端容器镜像（构建后 nginx 托管）
│   ├── Dockerfile.dev                       # 开发环境容器镜像
│   ├── nginx.conf                           # nginx 配置
│   ├── index.html
│   ├── public/                              # 静态资源
│   └── src/
│       ├── main.tsx                         # 应用入口
│       ├── App.tsx                          # 路由根
│       ├── api/                             # API 客户端（axios 封装）
│       │   ├── client.ts                    # axios 实例 + 拦截器（Token/错误）
│       │   ├── index.ts                     # API 聚合导出
│       │   ├── courses.ts / tasks.ts
│       │   ├── transcripts.ts / keypoints.ts
│       │   ├── summaries.ts / mindmaps.ts
│       │   ├── courseware.ts                # 课件页 API
│       │   ├── settings.ts                  # 用户自定义 API Key
│       │   ├── chat.ts                      # AI 问答（流式 SSE）
│       │   └── overview.ts                  # 概览数据
│       ├── components/                      # 通用组件
│       │   ├── Course/                      # 课程相关组件（P0）
│       │   │   ├── Player.tsx               # ArtPlayer 播放器封装 + hls.js
│       │   │   ├── Subtitle.tsx             # 字幕组件（开关/字号/联动）
│       │   │   ├── Keypoints.tsx            # 重点时间点列表
│       │   │   ├── Summary.tsx              # 分层课程总结
│       │   │   ├── Mindmap.tsx              # markmap 思维导图渲染
│       │   │   ├── Courseware.tsx           # 课件页展示
│       │   │   └── Sidebar.tsx              # 课程列表侧边栏
│       │   ├── Admin/                       # 管理员组件
│       │   │   ├── Layout.tsx               # 管理员页面布局
│       │   │   └── Sidebar.tsx              # 管理员侧边栏
│       │   ├── Modal/                       # 弹窗组件
│       │   │   ├── LoginModal.tsx           # 登录弹窗
│       │   │   ├── QrCodeLogin.tsx          # 扫码登录弹窗（国家网络身份认证/企业微信）
│       │   │   ├── ApiKeyModal.tsx          # 自定义 API Key 弹窗
│       │   │   ├── ChatModal.tsx            # AI 问答弹窗（流式 SSE）
│       │   │   ├── ChatFab.tsx             # AI 问答浮动按钮
│       │   │   ├── FeedbackModal.tsx        # 意见反馈浮窗
│       │   │   └── UploadVideoModal.tsx     # 本地视频上传弹窗
│       │   ├── GlobalPlayer.tsx             # 全局播放器组件
│       │   ├── Icons.tsx                    # SVG 图标组件（ChatIcon 等）
│       │   ├── Shell.tsx                    # 页面外壳/布局
│       │   ├── TaskProgress.tsx             # 任务进度环 + 浮窗
│       │   ├── Skeleton.tsx                 # 骨架屏加载动画
│       │   ├── StatusViews.tsx              # 状态视图（空/错误/加载）
│       │   ├── Toast.tsx                    # 提示组件
│       │   └── p1/                          # 【P1 占位】
│       │       ├── Export/                  # 导出（P1-02/03）
│       │       ├── Search/                  # 课内检索（P1-05）
│       │       ├── Note/                    # 笔记/书签（P1-06）
│       │       └── Quiz/                    # 复习题（P1-04）
│       ├── pages/                           # 页面
│       │   ├── Home.tsx                     # 主页/课程列表（P0，主入口）
│       │   ├── Maintenance.tsx              # 维护页面
│       │   ├── Course/                      # 课程相关页面
│       │   │   └── Replay.tsx               # 课程详情：播放+字幕+重点+总结+导图+课件（P0）
│       │   ├── Admin/                       # 管理员页面
│       │   │   ├── Auth.tsx                 # 管理员登录（P0）
│       │   │   ├── Placeholder.tsx          # 管理员授权管理占位（P0）
│       │   │   ├── Aigc.tsx                 # AIGC 内容审核（P0）
│       │   │   ├── Tasks.tsx                # 任务监控（P0）
│       │   │   └── Storage.tsx              # 存储管理（P0）
│       │   └── p1/                          # 【P1 占位】
│       │       ├── ExportPage.tsx / SearchPage.tsx
│       │       └── NotePage.tsx / QuizPage.tsx
│       ├── hooks/                           # 自定义 hooks
│       │   ├── useTask.ts                   # 任务轮询/SSE
│       │   ├── useTheme.ts                  # 主题切换（浅色/深色）
│       │   ├── useFitZoom.ts                # 自适应缩放
│       │   ├── useHoverSupported.ts         # hover 能力检测
│       │   ├── useIsNarrowScreen.ts         # 窄屏检测
│       │   └── useOverlayScrollbar.ts       # 覆盖滚动条
│       ├── store/                           # 状态管理（zustand）
│       │   ├── auth.ts                      # 认证状态
│       │   ├── task.ts                      # 任务状态
│       │   ├── courseListData.ts            # 课程列表数据
│       │   ├── courseCache.ts               # 课程缓存
│       │   ├── courseUI.ts                  # 课程 UI 状态
│       │   ├── loginModal.ts                # 登录弹窗状态
│       │   ├── relogin.ts                   # 重新登录状态
│       │   ├── nowPlaying.ts                # 当前播放状态
│       │   ├── player.ts                    # 播放器状态
│       │   ├── apiKey.ts                    # API Key 状态（hasApiKey）
│       │   └── toast.ts                     # 提示状态
│       ├── types/                           # TS 类型定义
│       ├── utils/                           # 工具函数（时间格式化等）
│       └── styles/                          # 全局样式 + Tailwind 入口
│
├── scripts/                                 # 【运维脚本】
│   ├── run.ps1                              # Windows 一键启动
│   └── deploy.sh                            # Linux 服务器部署
│
├── storage/                                 # 【缓存/运行时目录】整体 gitignore
│   ├── db/                                  # SQLite 数据库文件（*.db 排除）
│   │   ├── backups/                         # 数据库备份目录
│   │   │   └── .gitkeep
│   │   └── .gitkeep
│   ├── videos/                              # 下载的视频缓存（排除）
│   │   └── .gitkeep
│   ├── audios/                              # 提取的音频缓存（排除）
│   │   └── .gitkeep
│   ├── courseware/                          # 课件页图片缓存（排除）
│   │   └── .gitkeep
│   ├── logs/                                # 日志目录（排除）
│   │   └── .gitkeep
│   └── exports/                             # 导出文件（排除）
│       └── .gitkeep
│
├── .env.example                             # 环境变量模板（提交）
├── .gitignore                               # 忽略规则
├── docker-compose.yml                       # 生产容器编排
├── docker-compose.dev.yml                   # 开发环境容器编排（热重载）
└── README.md                                # 项目总说明
```

## 二、模块职责划分

### 顶层
| 目录/文件 | 作用 |
| --- | --- |
| `docs/` | 全部原始参考资料（需求/PPT）+ 设计文档，供开发查阅，不参与运行 |
| `backend/` | FastAPI 后端，承载全部业务逻辑、解析流水线、外部 API 调用 |
| `frontend/` | React 前端，承载播放器、字幕、重点、总结、导图、课件展示与跳转联动 |
| `scripts/` | 运维脚本：Windows 一键启动、Linux 服务器部署 |
| `storage/` | 运行时数据（数据库/视频/音频/课件页/日志/导出），整体被 `.gitignore` 排除，仅保留 `.gitkeep` 占位 |
| `.env.example` | 环境变量模板，复制为 `.env` 使用 |
| `docker-compose.yml` | 一键复现前后端环境，保证多电脑一致 |

### backend 内部
| 模块 | 职责 |
| --- | --- |
| `app/main.py` | FastAPI 入口，挂载路由、CORS、GZip、全局异常处理、日志初始化、静态文件挂载 |
| `app/config.py` | 用 pydantic-settings 从 `.env` 加载配置，类型校验，无默认值 |
| `app/core/` | 横切关注点：日志、鉴权、异常、并发控制、缓存清理 |
| `app/security/` | 安全模块：用户自定义 API Key 加密/解密 |
| `app/db/` | SQLAlchemy 会话与 ORM 模型（11 张表），对应 SQLite |
| `app/schemas/` | Pydantic 请求/响应模型，与 ORM 解耦 |
| `app/api/` | REST 路由 + 依赖注入（当前用户、课程级权限校验）|
| `app/services/` | 业务编排：任务创建、授权校验、状态流转、SSE 推送、进度快照、字幕/课件导出 |
| `app/pipeline/` | 解析流水线核心：`orchestrator` 依次调度 `steps/`，`retry` 提供重试，`proc_registry` 管理子进程终止，`errors` 定义错误码 |
| `app/integrations/` | 外部 API 客户端封装，`http_pool` 提供 ASR/LLM 共享连接池，`vad_asr` 本地分句，`circuit_breaker` 熔断保护 |
| `app/workers/` | BackgroundTasks 入口，单任务独立执行，失败隔离 |
| `tests/` | API/流水线/服务层测试，外部 API 一律 mock |
| `scripts/` | 运维脚本：建库、清理缓存 |

### frontend 内部
| 模块 | 职责 |
| --- | --- |
| `api/` | axios 封装，统一 Token 注入与错误处理 |
| `components/Course/` | 课程相关组件：Player（ArtPlayer+hls.js）、Subtitle、Keypoints、Summary、Mindmap、Courseware、Sidebar |
| `components/Admin/` | 管理员组件：Layout、Sidebar |
| `components/Modal/` | 弹窗组件：LoginModal、ApiKeyModal、FeedbackModal、UploadVideoModal |
| `components/TaskProgress.tsx` | 任务进度环 + 浮窗（悬停显示已完成列表）|
| `components/Shell.tsx` | 页面外壳/布局 |
| `components/GlobalPlayer.tsx` | 全局播放器组件 |
| `pages/` | 路由页面：Home（主页/课程列表）、Course/Replay（课程详情）、Admin/Placeholder（管理员）|
| `hooks/` | `useTask`（任务轮询/SSE）、`useTheme`（主题切换）、`useFitZoom`、`useHoverSupported`、`useIsNarrowScreen`、`useOverlayScrollbar` |
| `store/` | zustand 全局状态（用户/任务/课程列表/课程缓存/UI/登录弹窗/重登录/当前播放/播放器/提示）|

## 三、P0 / P1 目录标记

- **P0（MVP 必须实现）**：上述所有非 `p1/` 目录。
- **P1（仅预留占位，MVP 不编码）**：所有 `p1/` 子目录，包括 `backend/app/api/v1/p1/`、`backend/app/services/p1/`、`frontend/src/components/p1/`、`frontend/src/pages/p1/`。每个 P1 占位文件仅含模块说明注释，不实现逻辑。

详细 P0/P1 划分见 `docs/09-p0-p1-roadmap.md`。