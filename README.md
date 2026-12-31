# 交大课录智析

**北京交通大学课程回放 AI 解析平台** — 将 60–120 分钟课堂录像转化为结构化复习资料：AI 字幕、重点跳转、分层总结、思维导图、课件提取，让学生 15 分钟精准复习一节课。

## 核心能力

| 能力 | 说明 |
| --- | --- |
| **AI 字幕** | 句级时间戳转写，点击字幕即跳转视频对应位置，偏差 ≤ 2 秒 |
| **重点时间点** | 自动识别核心概念 / 公式 / 例题 / 考点，一键跳转 |
| **分层课程总结** | 概览 → 章节要点 → 重点详解 → 复习提示，四级递进 |
| **两级思维导图** | 课程主题 → 知识模块 → 知识点，节点携带时间戳可跳转 |
| **课件提取** | 从课件流视频抽帧、pHash 去重、OCR 文字识别，点击跳转 |
| **课程级访问控制** | 登录自动授权所修课程，管理员可追加授权或撤回，撤回即时生效 |

所有 AI 生成内容均标注来源模型与时间戳，前端固定展示 AI 标识，防幻觉溯源。

## 技术架构

| 层 | 技术栈 |
| --- | --- |
| **前端** | React 18 + TypeScript + Vite + Tailwind CSS + ArtPlayer + markmap |
| **后端** | Python + FastAPI + BackgroundTasks（无重型消息队列）|
| **AI 引擎** | 硅基流动 API — ASR: `SenseVoiceSmall` / LLM: `Qwen3.5-4B` |
| **VAD 分句** | 本地 ffmpeg 静音检测，无需 GPU，2c4g 服务器可用 |
| **存储** | SQLite（业务库）+ 本地磁盘（视频/音频/课件缓存，可选阿里云 OSS）|

**零 GPU 依赖** — 全部 AI 能力调用外部云 API，普通云服务器即可运行。

## 核心约束

- **跳转精度** ≤ 2 秒（NFR-02）
- **失败隔离** — 单任务失败不干扰其他课程，失败可重试，已缓存结果不丢失（NFR-05/06）
- **授权校验** — 课程级授权，未授权无法查看视频/转写/解析结果（NFR-07）
- **AI 溯源** — 所有 AI 生成内容记录来源模型与时间戳，前端固定展示 AI 标识
- **思维导图** — 首版仅两级结构，不做跨课程知识图谱
- **音频格式** — Opus 24kbps 有损压缩，相比 WAV 减少 ~90% 体积

## 项目结构

```
BJTU-lecture-analy/
├── docs/               # 设计文档（需求/架构/数据模型/数据流/风险/环境变量/依赖）
├── backend/            # FastAPI 后端（pyproject.toml + uv 锁定）
│   └── app/
│       ├── api/        # REST 路由 + 依赖注入
│       ├── core/       # 日志/鉴权/异常/并发/音频锁/清理
│       ├── db/         # SQLAlchemy ORM（11 张表）
│       ├── schemas/    # Pydantic 请求/响应模型
│       ├── services/   # 业务编排 + SSE 推送 + 导出
│       ├── pipeline/   # 解析流水线（7 步）
│       ├── integrations/ # 外部 API 客户端 + VAD + 熔断器
│       └── workers/    # BackgroundTasks 入口
├── frontend/           # React 前端（package-lock.json 锁定）
│   └── src/
│       ├── api/        # axios 封装
│       ├── components/ # Player/Subtitle/Keypoints/Summary/Mindmap/Courseware
│       ├── pages/      # CourseList/CourseDetail/AdminAuth
│       ├── hooks/      # useTask/useTheme
│       └── store/      # zustand 全局状态
├── scripts/            # run.ps1 / deploy.sh
├── storage/            # 运行时数据（gitignore）
├── .env.example        # 环境变量模板
├── docker-compose.yml  # 生产容器编排
└── docker-compose.dev.yml # 开发环境容器编排
```

完整目录树与模块职责见 [`docs/03-directory-structure.md`](docs/03-directory-structure.md)。

## 本地开发

### 前置依赖

| 工具 | 版本要求 | 用途 |
| --- | --- | --- |
| Python | 3.12+ | 后端运行时 |
| uv | 最新 | Python 包管理（替代 pip/venv）|
| Node.js | 20+ | 前端运行时 |
| ffmpeg | 任意 | 音视频处理 / VAD 分句 |
| Playwright Chromium | 自动安装 | SSO 无头浏览器登录 |

### Windows 一键脚本

```powershell
powershell scripts/run.ps1              # 环境初始化 + 启动前后端 + sqlite-web
powershell scripts/run.ps1 -SkipSetup   # 跳过初始化，直接启动
powershell scripts/run.ps1 -SetupOnly   # 仅环境初始化，不启动服务
```

脚本自动完成：检查依赖 → 安装依赖 → 配置 `.env` → 后台启动后端/前端/sqlite-web → 实时展示日志。按 `Ctrl+C` 停止所有服务。

### 环境配置

```bash
cp .env.example .env
# 编辑 .env，至少填入 SILICONFLOW_API_KEY
```

完整环境变量说明见 [环境变量](#环境变量) 章节与 [`docs/07-env-vars.md`](docs/07-env-vars.md)。

### 后端

```bash
cd backend
uv sync --dev                              # 安装依赖（含开发工具）
uv run playwright install chromium         # SSO 登录依赖
uv run python scripts/init_db.py           # 初始化 / 迁移 SQLite
uv run uvicorn app.main:app --port 8000    # 启动后端
```

> **Windows 注意**：不要用 `uvicorn --reload` 启动。reload 会强制 `WindowsSelectorEventLoop`，与 Playwright async API 的 `ProactorEventLoop` 冲突，导致 SSO 登录 500。

- API 文档：http://localhost:8000/docs
- 健康检查：http://localhost:8000/api/v1/health

### 前端

```bash
cd frontend
npm ci          # 安装锁定依赖
npm run dev     # 启动开发服务器（HMR）
```

前端：http://localhost:5173

### 代码检查与测试

```bash
# 后端
cd backend
uv run ruff check .          # Lint
uv run mypy app/             # 类型检查
uv run pytest                # 单元测试

# 前端
cd frontend
npm run typecheck            # tsc --noEmit
npm run build                # 生产构建验证
```

### 数据库管理

```bash
python -m sqlite_web.sqlite_web backend/storage/db/app.db --port 8080 --no-browser
```

访问 http://localhost:8080 可在浏览器中查看和编辑 SQLite 数据。


## 部署

### 服务器部署（Ubuntu + Docker + CI/CD）

**CI/CD 流水线**（`.github/workflows/deploy.yml`）：
- push 到 `main` → GitHub 云端跑测试（ruff/mypy/pytest + tsc/build）→ 服务器 self-hosted runner 自动部署
- PR 到 `main` → 仅跑测试，不部署

**服务器初始化**：
```bash
sudo apt install -y docker.io docker-compose-v2
sudo systemctl enable docker
git clone FSYShu/BJTU-lecture-analy ~/BJTU-lecture-analy && cd ~/BJTU-lecture-analy
# 放置 .env，配置镜像加速器
bash scripts/deploy.sh          # 首次部署
```

**日常更新**：`git push origin main` 即自动触发部署。

## 文档索引

| 文档 | 内容 |
| --- | --- |
| [00-requirements-and-product-design](docs/00-requirements-and-product-design.md) | 需求分析与产品设计 |
| [01-platform-feasibility-analysis](docs/01-platform-feasibility-analysis.md) | 北交大课程平台抓取可行性分析 |
| [02-architecture](docs/02-architecture.md) | 系统分层整体架构（输入/处理/引擎/输出层）|
| [03-directory-structure](docs/03-directory-structure.md) | 完整目录树 + 模块职责 |
| [04-data-model](docs/04-data-model.md) | SQLite 表设计（11 张表）|
| [05-data-flow](docs/05-data-flow.md) | 异步解析任务完整数据流（六步流水线）|
| [06-risk-handling](docs/06-risk-handling.md) | 风险对应的代码层面处理 |
| [07-env-vars](docs/07-env-vars.md) | 环境变量清单说明 |
| [08-dependencies](docs/08-dependencies.md) | pyproject.toml / package.json 依赖示例 |
| [09-p0-p1-roadmap](docs/09-p0-p1-roadmap.md) | P0/P1 模块划分 |
| [10-mvp-implementation-plan](docs/10-mvp-implementation-plan.md) | MVP 实现计划与完成状态 |
| [11-summary-and-detailed-design](docs/11-summary-and-detailed-design.md) | 概要与详细设计文档 |
| [12-black-box-test-report](docs/12-black-box-test-report.md) | 核心功能黑盒测试报告 |