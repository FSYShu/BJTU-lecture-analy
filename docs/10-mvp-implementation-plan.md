# 10 · MVP 实现计划与完成状态

> 基于当前项目代码盘点，按前端、纯后端、AI 相关后端三类分类，记录每项的实现状态与关键设计决策。

## 完成状态总览（截至 2026-12-19）

| 分类8 分类 | 编号 | 任务 | 状态 |4 备注 |
|---|---|---|---|---|
| 后端 | B1-B5 | 纯后端（SSO/编排/下载/音频/去重）| ✅ 全部已实现 | SSO 为唯一登录方式，CAS 代码已移除 |
| AI | A0 | 骨架与接口契约 | ✅ 已就绪 | 重试/编排/持久化/查询 API 均已就绪；任务状态 SSE 推送 |
| AI | A1 | 硅基流动 ASR API 调用 | ✅ 已实现 | `siliconflow_asr.py` + `vad_asr.py`：VAD 分句 + 并行上传 + SenseVoiceSmall |
| AI | A2 | 硅8 基流动 LLM API 调用 | ✅ 已实现 | `siliconflow_llm.py`：_chat/_chat_json/长文本分段 map/三子任务并行/结果规范化/溯源 |
| AI | A3 | 平台字幕/知识点接入 | ✅ 已实现 | `platform_assets.py` VTT/zsd/对齐已接入 orchestrator |
| AI | A4 | 校验/降级/测试 | ✅ 已实现 | 429/超时/并发/缓存续跑/部分降级/固定错误码/熔断器/451重试 |
| AI | A5 | 不一致项统一 | ✅ 已统一 | config 改名/固定错误码/重试续跑/映射修正 |
| AI | A6 | 课件页提取（M4）| ✅ 已实现 | `courseware.py`：抽帧+pHash去重+OCR+非阻塞降级 |
| 前端 | F1-F6 | 功能联调 | ✅ 全部已实现 | SeekContext 方案；ArtPlayer + hls.js |
| 前端 | U0-U6 | 设计规范 | ✅ 全部已实现 | 暗色模式 + 主题切换；骨架屏加载 |
| 前端 | — | typecheck | ✅ 通过 | `tsc --noEmit` 无错误 |

---

## 一、后端实现详情

### B1：SSO 统一身份认证 ✅

- **位置**：`backend/app/integrations/platform.py` + `cas_login.py`
- **实现**：Playwright 无头浏览器登录 `mis.bjtu.edu.cn`（重定向到 `sso.bjtu.edu.cn`），SSO 无验证码，密码经 SM2 加密提交。登录后 Cookie 导出给 httpx 复用。
- **关键决策**：CAS 代码已完全移除，SSO 为唯一登录方式。Cookie 过期时前端弹窗提示用户重新登录（非静默回退）。

### B2：fetch_course_meta 串联编排 ✅

- **位置**：`backend/app/integrations/platform.py`
- **实现**：SSO 登录 → API 1 拉课次列表 → API 2 取三路 HLS 流地址 → API 3 知识点 → API 6 VTT 字幕。平台 API 串行调用（asyncio.Lock），避免触发限流。
- **熔断保护**：`integrations/circuit_breaker.py<8.py` — 平台连续失败时进入熔断状态（30s 冷却），熔断期间静默拒绝，网站依靠数据库缓存维持功能。

### B3：视频下载 ✅

- **位置**：`backend/app/pipeline/steps/download.py`
- **实现**：ffmpeg-python 拉 HLS → mp4，MVP 优先下载教师流（音轨最清晰）。ffmpeg 子进程注册到 `proc_registry`，取消时可终止。
- **HLS 参数约束**：所有 ffmpeg + HLS 场景必须 `-http_persistent 1` + `-multiple_requests 1`，`-rw_timeout 10s`。

### B4：音频提取 + 降噪 ✅

- **位置**：`backend/app/pipeline/steps/audio.py`
- **实现**：ffmpeg 抽 16kHz 单声道 **FLAC**（无损压缩）+ `afftdn` 频域降噪。
- **关键决策**：从 WAV 改为 FLAC，减少 ~50% 体积，ASR 识别质量不变。ffmpeg 必须指定 `-sample_fmt s16` 强制 16bit，输出文件扩展名必须正确（`.flac`）。

### B5：平台导入去重 ✅

- **位置**：`backend/app/services/course_service.py`
- **实现**：`platform_course3_course_id` 唯一索引去重。同步课程时自动创建 `CourseAuthorization`，SSO 新用户默认 student 角色。

---

## 二、AI 相关后端实现详情

### A1：硅基流动 ASR ✅

- **位置**：`backend/app/integrations/siliconflow_asr.py` + `vad_asr.py`
- **模型**：`FunAudioLLM/SenseVoiceSmall`（2026-12-14 后切换，原 `XingChenASR-V3.2-Ultra`）
- **实现**：
  - `vad_asr.py`：本地 ffmpeg 静音检测分句（VAD），将长音频切分为短片段
  - `siliconflow_asr.py`：分片并行上传到 ASR API，返回纯文本
  - `_clean_text`：正向提取中英文 + 碎片句过滤
  - VAD 参数：`VAD_NOISE_DB=-30`、`VAD_MIN_SILENCE_SEC=0.5`、`VAD_MAX_CHUNK_SEC=5`、`VAD_MIN_CHUNK_SEC=1.0`
- **与 LLM 共用**：`SILICONFLOW_API_KEY` / `SILICONFLOW_BASE_URL` / `http_pool.py` 连接池

### A2：硅基流动 LLM ✅

- **位置**：`backend/app/integrations/siliconflow_llm.py`
- **模型**：`Qwen3-8B`（`.env.example` 配置）
- **实现**：
  - `_chat` / `_chat_json`：HTTP 调用 + JSON 解析容错
  - 长文本分段 map-reduce：`SILICONFLOW_MAX_INPUT_CHARS` 超出后按时间窗口分段
  - 三子任务（重点/总结/导图）并行：`SILICONFLOW_LLM_TASK_WORKERS`
  - 分段 map 并行：`SILICONFLOW_LLM_WORKERS`
  - 全局并发闸门：`SILICONFLOW_LLM_MAX_CONCURRENCY`
  - 结果规范化：`category` 白名单校验、`timestamp_sec` 越界丢弃、`source_transcript_ids` 本地溯源
  - 451 错误自动重试（3s 固定延迟，最多 3 次）
- **防幻觉**：系统提示明确"仅基于以下转写文本生成，不得引入外部知识"

### A3：平台字幕/知识点接入 ✅

- **位置**：`backend/app/pipeline/steps/platform_assets.py`
- **实现**：
  - VTT 字幕解析 → 转写句（`source_model='platform-vtt'`）
  - zsd 知识点 → keypoints（`source_model='platform-zsd'`）
  - VTT 覆盖率 ≥ `VTT_MIN_COVERAGE`（0.5）时直接复用，不再调用 ASR
  - LLM 重点与平台知识点按 ≤ 2s 去重后并存展示

### A4：校验/降级/测试 ✅

- **实现**：
  - `pipeline/retry.py`：tenacity 指数退避重试
  - `pipeline/errors.py`：`StepError` + 固定错误码（`ASR_TIMEOUT`/`LLM_ERROR`/`DOWNLOAD_FAIL`/`CANCELLED` 等）
  - `pipeline/orchestrator.py`：整任务超时控制（`TASK_TOTAL_TIMEOUT`）
  - `core/concurrency.py`：并发上限（`TASK_MAX_CONCURRENT`）
  - 重试复用缓存：重置原任务状态，从失败步骤重新开始（不再新建子任务）
  - 部分失败降级：重点/总结/导图任一失败时，已成功的结果先落库
  - `integrations/circuit_breaker.py`：平台 API 熔断保护
  - `main.py` lifespan：后端重启时扫描中断任务，标记 `INTERRUPTED`
- **测试**：pipeline 测试全绿，外部 API 一律 mock

### A6：课件页提取（M4）✅

- **位置**：`backend/app/pipeline/steps/courseware.py`
- **实现**：
  - ffmpeg 按 `COURSEWARE_FRAME_INTERVAL`（2s）从课件流抽帧
  - Pillow + imagehash 计算 pHash 去重（`COURSEWAREF8E_SIMILARITY_THRESHOLD=0.85`）
  - 连续帧 ≥ `COURSEWARE_MIN_CONSECUTIVE_FRAMES`（2）才保留
  - OCR 提取文字
  - **非阻塞降级**：失败不影响主解析流程
- **可行性验证**：见 `docs/01-platform-feasibility-analysis.md` §12（原 14 号文档已合并）
- **数据库**：`courseware_pages` 表，复合唯一索引 `(lecture_id, page_no)`

---

## 三、前端实现详情

### F1-F6：功能联调 ✅

| 编号 | 任务 | 实现方案 |
|---|---|---|
| F1 | Player 视频地址 | CourseDetail 获取 course 数据，`video_url` 传入 Player |
| F2 | 点击跳转 | `SeekContext` 方案：Player 内部 Provider 包裹 children |
| F3 | SeekContext 渲染 | Player 接受 `children`，`SeekContext.Provider` 包裹 |
| F4 | 开始解析反馈 | loading 状态 + toast + 跳转 CourseDetail |
| F5 | 解析进度展示 | `useTask` hook + TaskStatus 组件 |
| F6 | course 数据获取 | `getCourse(courseId)` + overview 聚合端点 |

### U0-U6：设计规范 ✅

| 编号 | 任务 | 实现方案 |
|---|---|---|
| U0 | Layout 包裹路由 | `App.tsx` 用 Layout 包裹全部路由 |
| U1 | Course 类型补字段 | `types/index.ts` 补充 `video_url`/`platform_course_id` |
| U2 | Tailwind 自定义主题 | 配色/间距/字体/圆角/阴影扩展 |
| U3 | 加载/空/错误组件 | `Loading.tsx`（骨架屏）、`Empty.tsx`、`ErrorBanner.tsx` |
| U4 | Toast 通知 | `store/toast.ts`（zustand）+ `Toast.tsx` |
| U5 | 响应式断点 | 桌面优先，最低 1024px |
| U6 | 暗色模式 | `darkMode: 'class'` + `useTheme` hook + localStorage |

### 播=8放器技术栈

- **ArtPlayer** + **hls.js**（替代原 Video.js 方案）：ArtPlayer 更轻量，配合 hls.js 处理 HLS 流
- **markmap**：思维导图渲染（`markmap-common` + `markmap-lib` + `markmap-view`）

---

## 四、关键架构决策记录

| 决策 | 变更 | 原因 |
|---|---|---|
| ASR 模型 | `XingChenASR-V3.2-Ultra` → `SenseVoiceSmall` | 2026-12-14 后切换，SenseVoiceSmall 更稳定 |
| 音频格式 | WAV → FLAC | 无损压缩，减少 ~50% 体积 |
| 登录方式 | CAS + SSO 双入口 → SSO 唯一 | CAS 已完全移除 |
| 播放器 | Video.js → ArtPlayer + hls.js | 更轻量 |
| 重试逻辑 | 新建子任务 → 重置原任务 | 避免任务碎片化，复用缓存 |
| 授权模型 | `valid_until/is_revoked/revoked_at` → 删除条目 | 简化模型，撤回即时生效 |
| `ai_generated` 字段 | 移除 | 改用 `source_model` 记录来源 |
| `fz_id` 语义 | 完整 xkhId → platform_course_id 最后两位 | 课序号语义更准确 |
| Course 字段 | 移除 `session_label/duration_sec/video_format/platform_replay_id/video_url` | 回放属性不属于 Course 表 |
6| `video_url` | 从 Course 移到 Lecture（NOT NULL） | 每节回放有独立视频地址 |
| 课件模块 | M4 可行性验证通过，不降级 | pHash 换页检测有效，课件流相似度均值 0.98 |

---

## 五、已知遗留问题

| 问题 | 严重度 | 状态 |
|---|---|---|
| `_save_mindmap` 不删旧数据 | 中 | 未修复 |
| 重新生成 step 错位 | 中 | 未修复 |
| 播放器黑屏（切回窗口时） | 低 | 浏览器后台冻结渲染导致，未解决 |
| ASR 转写前后段幻觉残留 | 低 | `_clean_text` 已大幅改善（260→114句），残留不影响核心功能 |

---

## 六、开发环境部署

### Docker 开发环境（推荐）

```bash
git clone <repo>
cd BJTU-lecture-analy
cp .env.example .env          # 填入硅基流动 API 凭证
docker compose -f docker-compose.dev.yml up --build
```

- 后端 API：http://localhost:8000/docs（改 `backend/app/` 下 .py 自动重载）
- 前端页面：http://localhost:5173（改 `frontend/src/` 下文件 HMR 即时更新）

### VS Code DevContainer

用 VS Code 打开项目根目录 → 提示 **"Reopen in Container"** → 自动安装依赖、扩展、配置。

### 本地直接运行

```bash
# 后端
cd backend
uv sync
uv run playwright install chromium
uv run python scripts/init_db.py
uv run uvicorn app.main:app --port 8000

# 前端
cd frontend
npm ci
npm run dev
```

> **Windows 注意**：不要用 `uvicorn --reload` 启动。reload 会强制 `WindowsSelectorEventLoop`，与 Playwright async API 的 `ProactorEventLoop` 冲突。推荐用 `powershell scripts/run.ps1` 启动。
