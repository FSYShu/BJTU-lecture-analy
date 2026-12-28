# 交大课录智析

**北京交通大学课程回放 AI 解析平台** — 将 60–120 分钟课堂录像转化为结构化复习资料：AI 字幕、重点跳转、分层总结、思维导图、课件页提取，让学生 15 分钟精准复习一节课。

---

## 核心能力

| 能力 | 说明 |
| --- | --- |
| **AI 字幕** | 句级时间戳转写，点击字幕即跳转视频对应位置，偏差 ≤ 2 秒 |
| **重点时间点** | 自动识别核心概念 / 公式 / 例题 / 考点，一键跳转 |
| **分层课程总结** | 概览 → 章节要点 → 重点详解 → 复习提示，四级递进 |
| **两级思维导图** | 课程主题 → 知识模块 → 知识点，节点携带时间戳可跳转 |
| **课件页提取** | 从课件流视频抽帧、pHash 去重、OCR 文字识别，点击跳转 |
| **课程级授权** | 教师授权后学生方可查看，撤回即时生效 |

所有 AI 生成内容均标注来源模型与时间戳，前端固定展示 AI 标识，防幻觉溯源。

---

## 技术架构

| 层 | 技术栈 |
| --- | --- |
| **前端** | React 18 + TypeScript + Vite + Tailwind CSS + ArtPlayer + markmap |
| **后端** | Python + FastAPI + BackgroundTasks（无重型消息队列）|
| **AI 引擎** | 硅基流动 API — ASR: `SenseVoiceSmall` / LLM: `Qwen3.5-4B` |
| **VAD 分句** | 本地 ffmpeg 静音检测，无需 GPU，2c4g 服务器可用 |
| **存储** | SQLite（业务库）+ 本地磁盘（视频/音频/课件缓存，可选阿里云 OSS）|
| **依赖锁定** | 后端 `uv` + `pyproject.toml`；前端 `package-lock.json` |

**零 GPU 依赖** — 全部 AI 能力调用外部云 API，普通云服务器即可运行。

---

## 快速启动

### Windows 一键启动

```powershell
powershell scripts/run.ps1              # 环境初始化 + 启动前后端
powershell scripts/run.ps1 -SkipSetup   # 跳过初始化，直接启动
```

脚本自动完成：检查 Python/uv/Node/ffmpeg → 安装依赖 → 配置 `.env` + API Key → 后台启动前后端 → 实时分类展示日志。按 `Ctrl+C` 停止所有服务。

### 手动启动

#### 1. 环境变量

```bash
cp .env.example .env
# 编辑 .env，填入硅基流动 API 凭证
```

#### 2. 后端

```bash
cd backend
uv sync                                      # 安装锁定依赖
uv run playwright install chromium           # SSO 登录依赖
uv run python scripts/init_db.py             # 初始化 SQLite
uv run uvicorn app.main:app --port 8000      # 启动后端
```

> **Windows 注意**：不要用 `uvicorn --reload` 启动。reload 会强制 `WindowsSelectorEventLoop`，与 Playwright async API 的 `ProactorEventLoop` 冲突，导致 SSO 登录 500。推荐用 `powershell scripts/run.ps1` 启动。

API 文档：http://localhost:8000/docs

#### 3. 前端

```bash
cd frontend
npm ci                  # 安装锁定依赖
npm run dev
```

前端：http://localhost:5173

### 登录

- **主入口**：打开前端即跳转北交大 SSO 统一身份认证（无验证码、SM2 加密）。输入学号/教工号 + 密码完成登录。
- **管理员入口**：`/admin/auth` 页面（本系统账号密码登录）。
- 登录成功后，后端按学号自动创建用户（role=student）并签发 JWT。

### Docker

```bash
# 生产环境
docker compose up --build

# 开发环境（热重载 + dev 依赖）
docker compose -f docker-compose.dev.yml up --build
```

- 后端 API：http://localhost:8000/docs（改 `backend/app/` 下 .py 自动重载）
- 前端页面：http://localhost:5173（改 `frontend/src/` 下文件 HMR 即时更新）
- 运行测试：`docker compose -f docker-compose.dev.yml exec backend uv run pytest`

#### VS Code DevContainer

用 VS Code 打开项目根目录 → 提示 **"Reopen in Container"** → 自动安装依赖、扩展、配置。详见 [`.devcontainer/README.md`](.devcontainer/README.md)。

---

## 环境变量

完整清单见 [`.env.example`](.env.example) 与 [`docs/07-env-vars.md`](docs/07-env-vars.md)。关键项：

| 类别 | 变量 | 说明 |
| --- | --- | --- |
| AI 凭证 | `SILICONFLOW_*` | 硅基流动 API Key / Base URL / 模型选择（ASR + LLM 共用）|
| 平台对接 | `PLATFORM_*` | 北交大课程平台 SSO 登录 + API 1/2/3/6 |
| 鉴权 | `SECRET_KEY` / `JWT_*` | JWT 签发与校验 |
| 缓存清理 | `CACHE_RETENTION_DAYS` / `CLEANUP_AUDIO_AFTER_TASK` | 自动清理策略 |
| VAD 分句 | `VAD_*` | 静音检测分句参数 |
| 课件提取 | `COURSEWARE_*` | 抽帧间隔 / 相似度阈值 / 最少连续帧 |

---

## 部署

### 服务器部署（Ubuntu + Docker + CI/CD）

**CI/CD 流水线**（`.github/workflows/deploy.yml`）：
- push 到 `main` → GitHub 云端跑测试（ruff/mypy/pytest + tsc/build）→ 服务器 self-hosted runner 自动部署
- PR 到 `main` → 仅跑测试，不部署

**服务器初始化**：
```bash
sudo apt install -y docker.io docker-compose-v2
sudo systemctl enable docker
git clone <仓库> ~/bjtu-la && cd ~/bjtu-la
# 放置 .env，配置镜像加速器
bash scripts/deploy.sh          # 首次部署
```

**日常更新**：`git push origin main` 即自动触发部署。

---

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

---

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
| [13-llm-concurrency-optimization](docs/13-llm-concurrency-optimization.md) | LLM 并发优化 |
| [14-sso-qrcode-capture](docs/14-sso-qrcode-capture.md) | SSO 二维码登录方案 |

---

## 核心约束

- **跳转精度** ≤ 2 秒（NFR-02）
- **失败隔离** — 单任务失败不干扰其他课程，失败可重试，已缓存结果不丢失（NFR-05/06）
- **授权校验** — 课程级授权，未授权无法查看视频/转写/解析结果（NFR-07）
- **AI 溯源** — 所有 AI 生成内容记录来源模型与时间戳，前端固定展示 AI 标识
- **思维导图** — 首版仅两级结构，不做跨课程知识图谱
- **音频格式** — Opus 24kbps 有损压缩，相比 WAV 减少 ~90% 体积