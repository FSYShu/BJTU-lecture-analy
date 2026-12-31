# 08 · 核心依赖示例

> 对应产出清单第 7 项。后端 `pyproject.toml`（uv 锁定）与前端 `package.json`（npm 锁定）关键依赖示例。实际文件见 `backend/pyproject.toml` 与 `frontend/package.json`。

## 一、后端 pyproject.toml（uv 锁定）

```toml
[project]
name = "bjtu-lecture-analy-backend"
version = "0.1.0"
description = "交大课录智析后端 - 北京交通大学课程回放AI解析平台"
requires-python = ">=3.11,<3.15"
readme = "README.md"

# 全部依赖锁定版本范围，uv.lock 锁定精确版本保证多电脑一致
dependencies = [
    # Web 框架
    "fastapi>=0.168,<0.169",
    "uvicorn[standard]>=0.32,<0.33",
    # 配置
    "pydantic>=2.9,<3",
    "pydantic-settings>=2.6,<3",
    # 数据库 ORM
    "sqlalchemy>=2.0,<3",
    # 鉴权
    "bcrypt>=4,<6",
    "python-jose[cryptography]>=3.3,<4",
    # HTTP 客户端（调用硅基流动 ASR/LLM/课程平台）
    "httpx2>=0.27",
    # 视频/音频处理
    "ffmpeg-python>=0.2,<0.3",
    # 日志
    "loguru>=0.7,<0.8",
    # 工具
    "python-multipart>=0.0.9",   # FastAPI 表单/文件上传
    "tenacity>=8.2,<9",          # 重试策略
    # 浏览器自动化（SSO 登录）
    "playwright>=1.64.0",
    # 课件页提取（M4 模块）
    "Pillow>=10,<14",            # 图片处理
    "imagehash>=4,<5",           # 感知哈希去重
    "python-pptx>=1.0.2",        # PPTX 导出
    "img2pdf>=0.6.3",            # PDF 导出
]

[project.optional-dependencies]
dev = [
    "pytest>=8.3,<9",
    "pytest-asyncio>=0.24,<0.25",
    "pytest-cov>=5,<6",

    "ruff>=0.7,<0.8",
    "mypy>=1.13,<2",
]

[build-system]
requires = ["hatchling"]
build-backend = "hatchling.build"

[tool.hatch.build.targets.wheel]
packages = ["app"]

[tool.ruff]
line-length = 100
target-version = "py311"

[tool.ruff.lint]
select = ["E", "F", "I", "UP", "B"]
ignore = ["B008"]  # FastAPI Depends() 在参数默认值中是标准模式

[tool.ruff.lint.per-file-ignores]
"app/integrations/platform.py" = ["E501"]  # 含嵌入 JavaScript 代码的多行字符串

[tool.pytest.ini_options]
asyncio_mode = "auto"
testpaths = ["tests"]
```

**与文档初版的差异**：
- `passlib[bcrypt]` → `bcrypt`（直接使用 bcrypt 库，不再经 passlib 间接依赖）
- `playwright` 从 optional `captcha` 分组提升为 required（SSO 登录依赖 Playwright）
- Python 版本约束 `>=3.11` → `>=3.11,<3.15`
- 新增 `Pillow` / `imagehash` / `python-pptx` / `img2pdf`（M4 课件模块依赖）
- `fastapi` 版本从 `>=0.115` 升级到 `>=0.168`
- `httpx` → `httpx2`（HTTP/2 支持，兼容原有 API）
- 新增 `[tool.ruff.lint]` 配置（select = E/F/I/UP/B，ignore = B008，per-file-ignores）
- 前端新增 `@tailwindcss/container-queries`、`@tanstack/react-table`

**锁定方式**：
```bash
cd backend
uv sync                 # 按 pyproject.toml + uv.lock 安装
uv add <pkg>            # 新增依赖会更新 uv.lock
uv lock --upgrade       # 升级锁
```
`uv.lock` **必须提交**，保证不同开发电脑依赖完全一致。

## 二、前端 package.json（npm 锁定）

```json
{
  "name": "bjtu-lecture-analy-frontend",
  "private": true,
  "version": "0.1.0",
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "tsc -b && vite build",
    "preview": "vite preview",
    "typecheck": "tsc --noEmit"
  },
  "dependencies": {
    "@tailwindcss/container-queries": "^0.1.1",
    "@tanstack/react-table": "^8.21.3",
    "artplayer": "^5.4.0",
    "axios": "^1.7.7",
    "hls.js": "^1.7.4",
    "markdown-it": "^15.3.0",
    "markmap-common": "^0.18.8",
    "markmap-lib": "^0.18.11",
    "markmap-view": "^0.18.0",
    "qrcode.react": "^4.2.0",
    "react": "^18.3.1",
    "react-dom": "^18.3.1",
    "react-router-dom": "^6.27.0",
    "zustand": "^5.0.1"
  },
  "devDependencies": {
    "@types/markdown-it": "^14.2.0",
    "@types/react": "^18.3.12",
    "@types/react-dom": "^18.3.1",
    "@vitejs/plugin-react": "^4.3.3",
    "typescript": "^5.6.3",
    "vite": "^5.4.10",
    "tailwindcss": "^3.4.14",
    "postcss": "^8.4.47",
    "autoprefixer": "^10.4.20"
  }
}
```

**与文档初版的差异**：
- `video.js` → `artplayer` + `hls.js`（ArtPlayer 更轻量，配合 hls.js 处理 HLS 流）
- 新增 `markmap-common`（markmap 依赖项）
- 新增 `@tailwindcss/container-queries`（容器查询支持）
- 新增 `@tanstack/react-table`（表格组件）
- 移除 `eslint` 相关 devDependencies（项目未使用 ESLint）

**锁定方式**：
```bash
cd frontend
npm ci                  # 按 package-lock.json 精确安装（CI/多电脑一致）
npm install <pkg>       # 新增依赖会更新 package-lock.json
```
`package-lock.json` **必须提交**。

## 三、外部运行时依赖（非包管理）

| 依赖 | 用途 | 部署要求 |
| --- | --- | --- |
| ffmpeg | 视频音频提取、降噪、VAD 分句、课件抽帧 | 容器内安装；本地开发需系统安装 ffmpeg |
| SQLite | 业务数据库 | Python 内置 sqlite3，无需单独部署 |
| Playwright | SSO 登录（必需）| `uv run playwright install chromium`；SSO 登录依赖 Playwright 模拟浏览器操作 |

`docker-compose.yml` 对应的 `backend/Dockerfile` 需 `apt-get install -y ffmpeg`。