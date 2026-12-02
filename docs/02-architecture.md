# 02 · 系统分层整体架构

> 对应产出清单第 1 项。描述输入层 / 处理层 / 引擎层 / 输出层四层流水线，以及与前端、后端、外部 API、存储的对接关系。

## 一、四层流水线总览

```
┌─────────────────────────────────────────────────────────────────────┐
│                        输入层 (Input Layer)                          │
│   课程平台回放列表 · 单条人工导入 · 已授权视频元数据                   │
│   支持格式: MP4 / FLV / HLS                                          │
└──────────────────────────┬──────────────────────────────────────────┘
                           │ 拉取回放元数据 + 视频地址
                           ▼
┌─────────────────────────────────────────────────────────────────────┐
│                        处理层 (Processing Layer)                     │
│   视频下载 → 音频提取(ffmpeg) → 基硎降噪 → 人声音频                    │
│   中间产物落 storage/videos、storage/audios，按保留天数自动清理       │
└──────────────────────────┬──────────────────────────────────────────┘
                           │ 可供识别的人声音频
                           ▼
┌─────────────────────────────────────────────────────────────────────┐
│                        引擎层 (Engine Layer)                         │
│   ┌─────────────────┐    ┌──────────────────────────────────────┐   │
│   │ 硅基流动 ASR API.  │ →  │ 硅基流动大模型 API (DeepSeek/Qwen)   │   │
│   │ XingChenASR-V3.2  │    │ 重点抽取 / 分层总结 / 两级思维导图   │   │
│   │ 语音→带时间戳   │    │ 仅基于本节转写，记录来源时间戳        │   │
│   │ 转写文本        │    │                                      │   │
│   └─────────────────┘    └──────────────────────────────────────┘   │
│   全部调用外部云 API，无 GPU、无本地模型                              │
└──────────────────────────┬──────────────────────────────────────────┘
                           │ 结构化解析结果
                           ▼
┌─────────────────────────────────────────────────────────────────────┐
│                        输出层 (Output Layer)                         │
│   转写字幕 · 重点时间点 · 分层课程总结 · 两级思维导图                  │
│   持久化到 SQLite + 本地磁盘，前端展示并带 AI 生成标识                 │
└─────────────────────────────────────────────────────────────────────┘
```

## 二、与前后端 / 外部 API / 存储的对接关系

```
                    ┌──────────────────────────────┐
                    │     前端展示层 (React)        │
                    │  ArtPlayer · markmap · Tailwind│
                    │  字幕/重点/总结/导图联动跳转   │
                    └───────────────┬──────────────┘
                                    │ HTTP/JSON (Vite dev 5173)
                                    ▼
┌──────────────────┐    ┌──────────────────────────────┐    ┌──────────────────┐
│  外部 AI API     │◄──│   应用服务层 (FastAPI)        │──►│   数据存储层     │
│                  │   │                              │    │                  │
│ 硅基流动 ASR     │   │  api/    REST 路由+鉴权      │    │ SQLite 业务库    │
│  (XingChenASR)   │   │  services/ 业务编排          │    │  users/courses/  │
│                  │   │  pipeline/ 解析流水线        │    │  tasks/...       │
│ 硅基流动 LLM     │   │  workers/ BackgroundTasks    │    │                  │
│  (DeepSeek/Qwen) │   │  integrations/ API 客户端    │    │ 本地磁盘         │
│                  │   │  core/ 日志/鉴权/异常/清理    │    │  videos/audios/  │
│ 课程平台 API     │   │                              │    │  logs/exports/   │
│  (回放列表)      │   │  无 Redis / 无 RabbitMQ      │    │  (可选阿里云OSS) │
└──────────────────┘    └──────────────────────────────┘    └──────────────────┘
```

## 三、分层职责说明

### 输入层
- **SSO 统一身份认证**：通过 Playwright 无头浏览器登录北交大统一身份认证（`mis.bjtu.edu.cn` → 重定向到 `sso.bjtu.edu.cn`），SSO 无验证码，密码经 SM2 加密提交。登录后 Cookie 导出给 httpx 复用。服务器需校内网络访问（校内部署直连，或 MotionPro VPN 按需拨号）。CAS 登录代码保留供回退。
- **课程平台回放列表读取（P0-01/FR-17）**：CAS 登录后调用平台 API 1（`teachCalendar.shtml?method=toDisplyTeachCourses`）拉取课次列表，`cId` 写入 `courses.platform_course_id` 用于重复导入识别。
- **单条人工导入（P0-01/FR-01）**：学生/管理员提交一条授权视频 URL 作为备用方式，重复导入可识别。
- **格式兼容（FR-19）**：MP4 / FLV / HLS（平台实际为 HLS），由 `pipeline/steps/download.py` 统一处理。

### 处理层
- **视频下载**：`pipeline/steps/download.py`，先调平台 API 2（`toDisplyCourseSchedDetail`）取三路 HLS 流地址（教师/学生/课件），**MVP 优先下载教师流**（音轨最清晰、含板书口述），ffmpeg-python 拉 HLS → mp4，产物落 `storage/videos/`。
- **音频提取 + 基础降噪**：`pipeline/steps/audio.py`，从教师流 mp4 抽取 16kHz 单声道 wav + 基础降噪（highpass/afftdn），产物落 `storage/audios/`。
- **资源清理**：`core/cleanup.py` 按 `CACHE_RETENTION_DAYS` 清理过期缓存；任务完成且 `CLEANUP_AUDIO_AFTER_TASK=true` 时立即删除中间音频。

### 引擎层
- **硅基流动 ASR（`integrations/siliconflow_asr.py`，由 `xfyun_asr.py` 改名）**：输入人声音频，调用硅基流动 ASR 模型 `XingChenAGI/XingChenASR-V3.2-Ultra`，输出带句级时间戳的转写文本。鉴权与 LLM 共用 Bearer Token。失败按 `SILICONFLOW_ASR_MAX_RETRY` 重试，超时降级。平台已有 VTT 字幕（API 6）可作为补充/校验来源。
- **硅基流动大模型（`integrations/siliconflow_llm.py`）**：输入转写文本分段，输出重点时间点、分层课程总结、两级思维导图。**仅基于本节转写生成**，每条结果记录来源时间戳，避免幻觉。平台已有知识点（API 3 `zsd`）可作为重点时间点的补充/校验，与 LLM 结果做时间点对齐校验（偏差 ≤ 2 秒）。
- **无 GPU**：全部为 HTTPS API 调用，普通云服务器可运行。

### 输出层
- **持久化**：`pipeline/steps/persist.py` 将转写字幕、重点、总结、导图写入 SQLite（见 `docs/04-data-model.md`）。
- **前端展示**：通过 FastAPI REST 接口返回，前端用 ArtPlayer 播放（配合 hls.js 处理 HLS 流）、markmap 渲染导图，所有 AI 生成内容带 `ai_generated=true` 标识。
- **跳转联动**：字幕句 / 重点 / 导图节点均携带视频时间点，前端点击后调用 `player.currentTime(t)`，偏差 ≤ 2 秒（`TIMESTAMP_TOLERANCE_SEC`）。

## 四、关键架构决策

| 决策 | 选择 | 理由 |
| --- | --- | --- |
| 后台任务 | FastAPI BackgroundTasks | MVP 不引入 RabbitMQ/Redis，单服务轻量部署（NFR-10/11）|
| 数据库 | SQLite | 轻量、单文件、普通云服务器可运行（NFR-10）|
| AI 能力 | 全部外部云 API | 无 GPU 依赖，按量付费，符合学生团队预算 |
| 依赖锁定 | uv + pyproject.toml / package-lock.json | 多电脑协作部署一致性 |
| 思维导图 | 两级结构 | 首版仅"课程主题—知识模块—知识点"，不做跨课程知识图谱 |
| 失败隔离 | 单任务独立 try/except + 状态机 | 单任务失败不阻塞其他课程（NFR-05/06）|| 校内网络 | 服务器需访问 `lmt5.bjtu.edu.cn:8880` / `123.121.147.7:88` | 校内部署直连最优；校外则 MotionPro VPN 按需拨号（解析时连，下载完断）。视频流前端直连学校服务器，不走本机带宽 |
