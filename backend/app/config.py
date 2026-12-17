"""应用配置加载。从 .env 读取，pydantic-settings 做类型校验。

对应 docs/07-env-vars.md 全部环境变量。禁止硬编码密钥。
"""

from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

_ENV_FILE = Path(__file__).resolve().parent.parent.parent / ".env"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=str(_ENV_FILE), env_file_encoding="utf-8", extra="ignore")

    app_env: str = "dev"
    app_name: str = "BJTU-lecture-analy"
    app_host: str = "0.0.0.0"
    app_port: int = 8000
    app_log_level: str = "INFO"

    database_url: str = "sqlite:///./storage/db/app.db"

    secret_key: str = "dev-only-secret-key-set-SECRET_KEY-in-prod"
    jwt_algorithm: str = "HS256"
    jwt_access_token_expire_minutes: int = 480
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"

    storage_root: str = "./storage"
    video_cache_dir: str = "./storage/videos"
    audio_cache_dir: str = "./storage/audios"
    log_dir: str = "./storage/logs"
    export_dir: str = "./storage/exports"
    cache_retention_days: int = 7
    cleanup_audio_after_task: bool = True

    # ---------- 本地 ffmpeg VAD 分句 ----------
    vad_noise_db: int = -30                # 静音判定阈值（dB，越低越严格）
    vad_min_silence_sec: float = 0.5       # 最短静音时长（秒）才判定为断句点
    vad_max_chunk_sec: int = 5             # 单片段最大时长（秒），超过则硬切
    vad_min_chunk_sec: float = 1.0         # 单片段最小时长（秒），低于则合并到相邻段

    # ---------- 硅基流动 AI（ASR + LLM 共用同一 API Key / Base URL）----------
    siliconflow_api_key: str = ""
    siliconflow_base_url: str = "https://api.siliconflow.cn/v1"

    # ASR（A1）：语音转写，输出句级时间戳
    siliconflow_asr_model: str = "FunAudioLLM/SenseVoiceSmall"  # 硅基流动 ASR 模型名
    siliconflow_asr_timeout: int = 120                          # 单片段 API 超时（秒）
    siliconflow_asr_workers: int = 4                            # 并行上传片段数

    # LLM（A2）：重点 / 分层总结 / 两级思维导图
    siliconflow_model: str = "Qwen/Qwen3-8B"
    siliconflow_timeout: int = 120
    siliconflow_max_retry: int = 3
    # 单次投喂的最大转写字符数，超出后按时间窗口分段做 map-reduce（docs/00:129）
    siliconflow_max_input_chars: int = 12000
    # 并发：三个子任务并行度 / 单个子任务内分段 map 并行度 / 全局在飞请求上限
    # 全部设 1：等价串行，规避 Qwen3-8B 免费层限流（并行 9 请求触发 429）；
    # map_ordered/workers=1 退化为 for 循环，ThreadPoolExecutor/max_workers=1 等价串行
    siliconflow_llm_task_workers: int = 1
    siliconflow_llm_workers: int = 1
    siliconflow_llm_max_concurrency: int = 1
    # 硅基流动 HTTP 连接池（LLM 与 ASR 共用，keep-alive 连接复用，省掉重复 TCP/TLS 握手）
    siliconflow_http_max_connections: int = 20
    siliconflow_http_max_keepalive: int = 10
    siliconflow_http_keepalive_expiry: float = 30.0

    platform_base_url: str = ""
    platform_video_formats: str = "mp4,flv,hls"
    platform_request_timeout: int = 60
    platform_sso_login_url: str = "https://mis.bjtu.edu.cn"
    platform_cookie_ttl: int = 28800

    task_total_timeout: int = 3600
    task_max_concurrent: int = 2
    timestamp_tolerance_sec: int = 2
    # 平台 VTT 字幕覆盖时长占比达到该阈值时直接复用，不再调用 ASR（docs/01:948）
    vtt_min_coverage: float = 0.5

    oss_access_key_id: str = ""
    oss_access_key_secret: str = ""
    oss_endpoint: str = ""
    oss_bucket_name: str = ""
    oss_enabled: bool = False

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]

    @property
    def is_prod(self) -> bool:
        return self.app_env == "prod"


@lru_cache
def get_settings() -> Settings:
    return Settings()


settings = get_settings()