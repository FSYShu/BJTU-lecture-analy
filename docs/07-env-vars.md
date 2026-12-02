# 07 · 环境变量清单说明

> 对应产出清单第 6 项。模板见根目录 `.env.example`，复制为 `.env`（被 `.gitignore` 排除，禁止入库）。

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
| `CORS_ORIGINS` | 跨域白名单，逗号分隔 |

### 本地存储与清理
| 变量 | 说明 |
| --- | --- |
| `STORAGE_ROOT` | 存储根 |
| `VIDEO_CACHE_DIR` | 视频缓存 |
| `AUDIO_CACHE_DIR` | 音频缓存 |
| `LOG_DIR` | 日志目录 |
| `EXPORT_DIR` | 导出目录（P1）|
| `CACHE_RETENTION_DAYS` | 缓存保留天数 |
| `CLEANUP_AUDIO_AFTER_TASK` | 任务成功后是否立即删音频 |

### 硅基流动 ASR（XingChenASR）
> 与 LLM 共用 `SILICONFLOW_API_KEY` / `SILICONFLOW_BASE_URL`，仅模型不同。
| 变量 | 说明 |
| --- | --- |
| `SILICONFLOW_ASR_MODEL` | `XingChenAGI/XingChenASR-V3.2-Ultra`（默认）|
| `SILICONFLOW_ASR_TIMEOUT` | 单次请求超时（秒）|
| `SILICONFLOW_ASR_MAX_RETRY` | 失败重试次数 |
| `SILICONFLOW_ASR_CHUNK_SECONDS` | 单分片最长时长（秒），默认 480 |
| `SILICONFLOW_ASR_CHUNK_MAX_MB` | 单分片最大体积（MB），默认 20 |
| `SILICONFLOW_ASR_WORKERS` | 并行转写分片数，默认 4 |
| `SILICONFLOW_ASR_ALLOW_ESTIMATED_TIMESTAMPS` | 允许估算时间轴，默认 true |

### 硅基流动大模型
| 变量 | 说明 |
| --- | --- |
| `SILICONFLOW_API_KEY` | API Key |
| `SILICONFLOW_BASE_URL` | https://api.siliconflow.cn/v1 |
| `SILICONFLOW_MODEL` | Qwen/Qwen3-8B |
| `SILICONFLOW_TIMEOUT` / `SILICONFLOW_MAX_RETRY` | 超时与重试 |
| `SILICONFLOW_MAX_INPUT_CHARS` | 单次投喂最大字符数，超出后按时间窗口分段做 map-reduce |
| `SILICONFLOW_LLM_TASK_WORKERS` | 三子任务（重点/总结/导图）并行度，默认 1，1=串行 |
| `SILICONFLOW_LLM_WORKERS` | 单个子任务内分段（map 阶段）并行度，默认 1 |
| `SILICONFLOW_LLM_MAX_CONCURRENCY` | 全局在飞 LLM 请求上限（两个并行度的最终闸门），默认 1 |
| `SILICONFLOW_HTTP_MAX_CONNECTIONS` | LLM/ASR 共享连接池的最大连接数，默认 20 |
| `SILICONFLOW_HTTP_MAX_KEEPALIVE` | 保持复用的 keep-alive 连接数，默认 10 |
| `SILICONFLOW_HTTP_KEEPALIVE_EXPIRY` | keep-alive 空闲回收时间（秒），默认 30 |

> 并发相关变量只在性能上有差别：调大能压缩端到端时延，但会更容易撞上对端 429；`MAX_CONCURRENCY` 是硬闸门，前两个并行度再大也不会超过它。

### 课程平台对接（北交大 SSO + 平台 API）
| 变量 | 说明 |
| --- | --- |
| `PLATFORM_BASE_URL` | 北交大课程平台 API 根 |
| `PLATFORM_CAS_LOGIN_URL` | SSO 登录入口（`mis.bjtu.edu.cn`，重定向到 `sso.bjtu.edu.cn`）|
| `PLATFORM_USERNAME` | 后台自动登录用户名（pipeline 中 cas_login 使用）|
| `PLATFORM_PASSWORD` | 后台自动登录密码 |
| `PLATFORM_VIDEO_FORMATS` | 优先下载格式（mp4,flv,hls）|
| `PLATFORM_REQUEST_TIMEOUT` | 平台 API 请求超时（秒）|
| `PLATFORM_CAPTCHA_MODE` | 验证码模式：manual（人工输入）/ playwright（自动识别），CAS 回退时使用 |
| `PLATFORM_COOKIE_TTL` | SSO/CAS Cookie 有效期（秒），过期自动重新登录 |

> SSO 用户名/密码不在此配置，由用户在前端登录页手动输入，通过 API 传给后端 `sso_login(username, password)`。`PLATFORM_USERNAME`/`PLATFORM_PASSWORD` 仅用于后台 pipeline 自动登录。

### 任务调度
| 变量 | 说明 |
| --- | --- |
| `TASK_TOTAL_TIMEOUT` | 单任务整体超时（秒）|
| `TASK_MAX_CONCURRENT` | BackgroundTasks 并发上限 |
| `TIMESTAMP_TOLERANCE_SEC` | 跳转偏差容忍（NFR-02）|
| `VTT_MIN_COVERAGE` | VTT 字幕覆盖阈值（平台已有字幕的最低覆盖率，低于此值仍走 ASR）|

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