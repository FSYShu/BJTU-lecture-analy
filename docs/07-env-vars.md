# 07 · 环境变量清单说明

> 对应产出清单第 6 项。模板见根目录 `.env.example`，复制为 `.env`（被 `.gitignore` 排除，禁止入库）。config.py 不设默认值，`.env` 为唯一配置来源。

## 一、变量清单

### 应用基础
| 变量 | 说明 |
| --- | --- |
| `APP_ENV` | dev/prod，prod 关闭调试 |
| `APP_NAME` | 应用名 |
| `APP_HOST` / `APP_PORT` | 监听地址 |
| `APP_LOG_LEVEL` | DEBUG/INFO/WARNING/ERROR |

### 数据库
| 变量 | 说明 |
| --- | --- |
| `DATABASE_URL` | SQLite 连接串 |

### 安全 / 鉴权
| 变量 | 说明 |
| --- | --- |
| `SECRET_KEY` | JWT 签名密钥，生产必换强随机 |
| `JWT_ALGORITHM` | JWT 算法 |
| `JWT_ACCESS_TOKEN_EXPIRE_MINUTES` | Token 有效期（分钟）|
| `JWT_REFRESH_TOKEN_EXPIRE_DAYS` | Refresh Token 有效期（天），默认 3 |
| `CORS_ORIGINS` | 跨域白名单，逗号分隔 |

### 本地存储与清理
| 变量 | 说明 |
| --- | --- |
| `STORAGE_ROOT` | 存储根 |
| `VIDEO_CACHE_DIR` | 视频缓存 |
| `AUDIO_CACHE_DIR` | 音频缓存 |
| `LOG_DIR` | 日志目录 |
| `EXPORT_DIR` | 导出目录 |
| `COURSEWARE_IMAGE_DIR` | 课件页图片缓存目录 |
| `DB_BACKUP_DIR` | 数据库备份目录 |
| `CACHE_RETENTION_DAYS` | 缓存保留天数 |
| `CLEANUP_AUDIO_AFTER_TASK` | 任务成功后是否立即删音频 |

### 本地 ffmpeg VAD 分句
> 极轻量静音检测分句，不跑模型，2c4g 服务器可用。
| 变量 | 说明 |
| --- | --- |
| `VAD_NOISE_DB` | 静音判定阈值（dB，越低越严格），默认 -30 |
| `VAD_MIN_SILENCE_SEC` | 最短静音时长（秒）才判定为断句点，默认 0.5 |
| `VAD_MAX_CHUNK_SEC` | 单片段最大时长（秒），超过则硬切，默认 5 |
| `VAD_MIN_CHUNK_SEC` | 单片段最小时长（秒），低于则合并到相邻段，默认 1.0 |

### 硅基流动 ASR（SenseVoiceSmall）
> 与 LLM 共用 `SILICONFLOW_API_KEY` / `SILICONFLOW_BASE_URL`，仅模型不同。
| 变量 | 说明 |
| --- | --- |
| `SILICONFLOW_API_KEY` | API Key（ASR 与 LLM 共用）|
| `SILICONFLOW_API_KEYS` | 多 Key 轮换池：逗号分隔的额外全局 Key（来自不同账号，各自独立 RPM 限额），不配则只用主 Key |
| `SILICONFLOW_BASE_URL` | https://api.siliconflow.cn/v1 |
| `SILICONFLOW_ASR_MODEL` | `FunAudioLLM/SenseVoiceSmall`（默认）|
| `SILICONFLOW_ASR_TIMEOUT` | 单次请求超时（秒），默认 120 |
| `SILICONFLOW_ASR_WORKERS` | 并行上传片段数，默认 20 |
| `SILICONFLOW_ASR_MAX_CONCURRENCY` | ASR 按 api_key 隔离的并发上限，默认 20 |
| `SILICONFLOW_ASR_MAX_RETRY` | 429 限流时指数退避重试次数，默认 3 |
| `SILICONFLOW_ASR_MIN_INTERVAL` | 请求最小间隔（秒），平滑速率防 429，默认 0 |

### 硅基流动大模型
| 变量 | 说明 |
| --- | --- |
| `SILICONFLOW_LLM_MODEL` | `Qwen/Qwen3.5-4B`（默认）|
| `SILICONFLOW_LLM_TIMEOUT` | 单次请求超时（秒），默认 600 |
| `SILICONFLOW_LLM_MAX_RETRY` | 重试次数，默认 3 |
| `SILICONFLOW_LLM_MAX_INPUT_CHARS` | 单次投喂最大字符数，超出后按时间窗口分段做 map-reduce |
| `SILICONFLOW_LLM_MAX_TOKENS` | 单次 LLM 输出最大 token 数（含 thinking token），默认 32768 |
| `SILICONFLOW_LLM_WORKERS` | 三个子任务（keypoints/summary/mindmap）并行度，3=全部并行，默认 3 |
| `SILICONFLOW_LLM_MAX_CONCURRENCY` | LLM 步骤级并发上限：同时最多多少个 lecture 的 LLM 步骤并行，默认 3 |
| `SILICONFLOW_LLM_THINKING_BUDGET` | Qwen3.5 thinking_budget：限制思考 token 数量（0=关闭思考），默认 2000 |
| `SILICONFLOW_HTTP_MAX_CONNECTIONS` | LLM/ASR 共享连接池的最大连接数，默认 20 |
| `SILICONFLOW_HTTP_MAX_KEEPALIVE` | 保持复用的 keep-alive 连接数，默认 10 |
| `SILICONFLOW_HTTP_KEEPALIVE_EXPIRY` | keep-alive 空闲回收时间（秒），默认 30.0 |

> 并发相关变量只在性能上有差别：调大能压缩端到端时延，但会更容易撞上对端 429；`MAX_CONCURRENCY` 是硬闸门，并行度再大也不会超过它。

### 课程平台对接（北交大 SSO + 平台 API）
| 变量 | 说明 |
| --- | --- |
| `PLATFORM_BASE_URL` | 北交大课程平台 API 根 |
| `PLATFORM_SSO_LOGIN_URL` | SSO 登录入口（`mis.bjtu.edu.cn`，重定向到 `sso.bjtu.edu.cn`）|
| `PLATFORM_VIDEO_FORMATS` | 优先下载格式（mp4,flv,hls）|
| `PLATFORM_REQUEST_TIMEOUT` | 平台 API 请求超时（秒）|
| `PLATFORM_COOKIE_TTL` | SSO Cookie 有效期（秒），过期自动重新登录 |

> SSO 用户名/密码不在此配置，由用户在前端登录页手动输入，通过 API 传给后端 `sso_login(username, password)`。

### 任务调度
| 变量 | 说明 |
| --- | --- |
| `TASK_TOTAL_TIMEOUT` | 单任务整体超时（秒）|
| `TASK_AUDIO_MAX_CONCURRENCY` | 音频提取步骤并发上限 |
| `TASK_COURSEWARE_MAX_CONCURRENCY` | 课件提取步骤并发上限 |
| `TIMESTAMP_TOLERANCE_SEC` | 跳转偏差容忍（NFR-02）|
| `VTT_MIN_COVERAGE` | VTT 字幕覆盖阈值（平台已有字幕的最低覆盖率，低于此值仍走 ASR）|

### M4 课件页提取
| 变量 | 说明 |
| --- | --- |
| `COURSEWARE_FRAME_INTERVAL` | 抽帧间隔（秒），默认 2.0 |
| `COURSEWARE_FRAME_TIMEOUT` | ffmpeg 抽帧超时（秒），默认 1200 |
| `COURSEWARE_SIMILARITY_THRESHOLD` | 相邻帧相似度阈值，超过则跳过，默认 0.85 |
| `COURSEWARE_MIN_CONSECUTIVE_FRAMES` | 最少连续相同帧数才保留，默认 2 |

### 可选：阿里云 OSS
| 变量 | 说明 |
| --- | --- |
| `OSS_ACCESS_KEY_ID` / `OSS_ACCESS_KEY_SECRET` | OSS 凭证 |
| `OSS_ENDPOINT` / `OSS_BUCKET_NAME` | OSS 端点与桶 |
| `OSS_ENABLED` | false，开启后二进制资源上传 OSS |

## 二、安全要求

- `.env` **禁止入库**（已由 `.gitignore` 排除）。
- 生产环境 `SECRET_KEY` 必须替换为强随机值：`python -c "import secrets;print(secrets.token_urlsafe(32))"`。
- `APP_ENV=prod` 时关闭 FastAPI 调试与 `--reload`。
- 凡是 `*_KEY` / `*_SECRET` / `*_TOKEN` 字段，禁止硬编码到代码或提交到仓库。
- config.py 不设默认值，`.env` 为唯一配置来源，缺失变量启动时即报错。