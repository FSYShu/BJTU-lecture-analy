"""应用配置加载。从 .env 读取，pydantic-settings 做类型校验。

对应 docs/07-env-vars.md 全部环境变量。禁止硬编码密钥。
"""

from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

_ENV_FILE = Path(__file__).resolve().parent.parent.parent / ".env"
_BACKEND_DIR = Path(__file__).resolve().parent.parent
_STORAGE_DIR = _BACKEND_DIR / "storage"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=str(_ENV_FILE), env_file_encoding="utf-8", extra="ignore"
    )

    app_env: str
    app_name: str
    app_host: str
    app_port: int
    app_log_level: str

    database_url: str

    secret_key: str
    jwt_algorithm: str
    jwt_access_token_expire_minutes: int
    jwt_refresh_token_expire_days: int = 3
    cors_origins: str

    storage_root: str
    video_cache_dir: str
    audio_cache_dir: str
    log_dir: str
    export_dir: str
    db_backup_dir: str
    cache_retention_days: int
    cleanup_audio_after_task: bool

    # ---------- 本地 ffmpeg VAD 分句 ----------
    vad_noise_db: int  # 静音判定阈值（dB，越低越严格）
    vad_min_silence_sec: float  # 最短静音时长（秒）才判定为断句点
    vad_max_chunk_sec: int  # 单片段最大时长（秒），超过则硬切
    vad_min_chunk_sec: float  # 单片段最小时长（秒），低于则合并到相邻段

    # ---------- 硅基流动 AI（ASR + LLM 共用同一 API Key / Base URL）----------
    siliconflow_api_key: str
    # 多 Key 轮换池：逗号分隔的额外全局 Key，每个 Key 来自不同账号，独立 RPM 限额
    siliconflow_api_keys: str = ""
    siliconflow_base_url: str

    # ASR（A1）：语音转写，输出句级时间戳
    siliconflow_asr_model: str  # 硅基流动 ASR 模型名
    siliconflow_asr_timeout: int  # 单片段 API 超时（秒）
    siliconflow_asr_workers: int  # 并行上传片段数
    siliconflow_asr_max_concurrency: int  # ASR 按 api_key 隔离的并发上限
    siliconflow_asr_max_retry: int  # 429 限流时指数退避重试次数
    siliconflow_asr_min_interval: float  # 请求最小间隔（秒），平滑请求速率防止 429

    # LLM（A2）：重点 / 分层总结 / 两级思维导图
    siliconflow_llm_model: str
    siliconflow_llm_timeout: int
    # 三个子任务（keypoints/summary/mindmap）并行度，1=串行规避免费层限流
    siliconflow_llm_workers: int
    # LLM 步骤级并发上限：同时最多多少个 lecture 的 LLM 步骤并行
    siliconflow_llm_max_concurrency: int
    siliconflow_llm_max_retry: int
    # 单次投喂的最大转写字符数，超出后按时间窗口分段做 map-reduce（docs/00:129）
    siliconflow_llm_max_input_chars: int
    # 单次 LLM 输出最大 token 数（含 thinking token，Qwen3.5-4B 需 ≥32768）
    siliconflow_llm_max_tokens: int
    # Qwen3.5 thinking_budget：限制思考 token 数量，平衡质量与速度（0=关闭思考）
    siliconflow_llm_thinking_budget: int
    # 硅基流动 HTTP 连接池（LLM 与 ASR 共用，keep-alive 连接复用，省掉重复 TCP/TLS 握手）
    siliconflow_http_max_connections: int
    siliconflow_http_max_keepalive: int
    siliconflow_http_keepalive_expiry: float

    platform_base_url: str
    platform_video_formats: str
    platform_request_timeout: int
    platform_sso_login_url: str
    platform_cookie_ttl: int

    task_total_timeout: int

    # 步骤级并发上限：各步骤独立排队，任务不再整体阻塞
    task_audio_max_concurrency: int  # 音频提取同时进行数
    task_courseware_max_concurrency: int  # 课件提取同时进行数
    timestamp_tolerance_sec: int
    # 平台 VTT 字幕覆盖时长占比达到该阈值时直接复用，不再调用 ASR（docs/01:948）
    vtt_min_coverage: float

    # ---------- M4 课件页提取 ----------
    courseware_frame_interval: float
    courseware_frame_timeout: int  # ffmpeg 抽帧超时（秒）
    courseware_similarity_threshold: float
    courseware_min_consecutive_frames: int
    courseware_image_dir: str

    oss_access_key_id: str
    oss_access_key_secret: str
    oss_endpoint: str
    oss_bucket_name: str
    oss_enabled: bool

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]

    @property
    def api_keys_list(self) -> list[str]:
        """全局 Key 池：主 Key + 额外 Key（逗号分隔），去重去空。"""
        keys = [self.siliconflow_api_key]
        if self.siliconflow_api_keys:
            keys.extend(k.strip() for k in self.siliconflow_api_keys.split(",") if k.strip())
        # 去重保序，过滤空字符串
        seen: set[str] = set()
        result: list[str] = []
        for k in keys:
            if k and k not in seen:
                seen.add(k)
                result.append(k)
        return result

    @property
    def is_prod(self) -> bool:
        return self.app_env == "prod"

    def model_post_init(self, __context) -> None:
        """将 .env 中可能存在的相对路径强制转为基于 backend/ 的绝对路径。"""
        if self.database_url.startswith("sqlite:///./"):
            self.database_url = f"sqlite:///{_STORAGE_DIR / 'db' / 'app.db'}"
        for attr in (
            "storage_root",
            "video_cache_dir",
            "audio_cache_dir",
            "log_dir",
            "export_dir",
            "courseware_image_dir",
            "db_backup_dir",
        ):
            v = getattr(self, attr)
            if v.startswith("./"):
                setattr(self, attr, str(_BACKEND_DIR / v[2:]))


@lru_cache
def get_settings() -> Settings:
    return Settings()


settings = get_settings()
