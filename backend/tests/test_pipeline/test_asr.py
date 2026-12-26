"""硅基流动 ASR 客户端测试。

当前 ASR 模块只负责 API 调用（上传音频 → 返回纯文本），
分句/时间戳/校验逻辑已移至 vad_asr.py。
"""
from __future__ import annotations

import subprocess
import tempfile
import wave
from pathlib import Path

import httpx2 as httpx
import pytest

from app.config import settings
from app.integrations import siliconflow_asr


def _write_opus(path: Path, seconds: float, rate: int = 16000) -> Path:
    """生成指定时长的静音 Opus 文件。"""
    wav_tmp = Path(tempfile.mktemp(suffix=".wav"))
    with wave.open(str(wav_tmp), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(b"\x00\x00" * int(rate * seconds))
    subprocess.run(
        ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
         "-i", str(wav_tmp), "-c:a", "libopus", "-b:a", "24k", "-ar", str(rate), "-ac", "1",
         str(path)],
        check=True, capture_output=True,
    )
    wav_tmp.unlink(missing_ok=True)
    return path


@pytest.fixture(autouse=True)
def _clear_extra_keys(monkeypatch):
    """每个测试自动清空额外 Key 池，避免 .env 中 SILICONFLOW_API_KEYS 干扰。"""
    monkeypatch.setattr(settings, "siliconflow_api_keys", "")


@pytest.fixture()
def opus_file(tmp_path: Path) -> Path:
    return _write_opus(tmp_path / "audio.opus", 1.0)


def _mock_client(response: httpx.Response) -> httpx.Client:
    """创建一个 mock httpx client，对所有 POST 请求返回指定响应。"""
    client = httpx.Client(
        transport=httpx.MockTransport(lambda req: response),
    )
    return client


# --------------------------------------------------------------------------- #
# ensure_credentials
# --------------------------------------------------------------------------- #
def test_ensure_credentials_ok(monkeypatch):
    monkeypatch.setattr(settings, "siliconflow_api_key", "test-key")
    siliconflow_asr.ensure_credentials()


def test_ensure_credentials_missing(monkeypatch):
    monkeypatch.setattr(settings, "siliconflow_api_key", "")
    monkeypatch.setattr(settings, "siliconflow_api_keys", "")
    with pytest.raises(RuntimeError, match="API Key"):
        siliconflow_asr.ensure_credentials()


# --------------------------------------------------------------------------- #
# transcribe_chunk
# --------------------------------------------------------------------------- #
def test_transcribe_chunk_returns_text(monkeypatch, opus_file):
    monkeypatch.setattr(settings, "siliconflow_api_key", "test-key")
    monkeypatch.setattr(settings, "siliconflow_base_url", "https://api.siliconflow.cn/v1")
    monkeypatch.setattr(
        "app.integrations.http_pool.get_client",
        lambda *args, **kwargs: _mock_client(httpx.Response(200, json={"text": "你好世界。"})),
    )
    result = siliconflow_asr.transcribe_chunk(opus_file)
    assert result == "你好世界。"


def test_transcribe_chunk_falls_back_to_segments(monkeypatch, opus_file):
    monkeypatch.setattr(settings, "siliconflow_api_key", "test-key")
    monkeypatch.setattr(settings, "siliconflow_base_url", "https://api.siliconflow.cn/v1")
    monkeypatch.setattr(
        "app.integrations.http_pool.get_client",
        lambda *args, **kwargs: _mock_client(httpx.Response(200, json={
            "segments": [
                {"start": 0.0, "end": 2.0, "text": "开场。"},
                {"start": 2.0, "end": 4.5, "text": "定义。"},
            ]
        })),
    )
    result = siliconflow_asr.transcribe_chunk(opus_file)
    assert result == "开场。 定义。"


def test_transcribe_chunk_empty_response(monkeypatch, opus_file):
    monkeypatch.setattr(settings, "siliconflow_api_key", "test-key")
    monkeypatch.setattr(settings, "siliconflow_base_url", "https://api.siliconflow.cn/v1")
    monkeypatch.setattr(
        "app.integrations.http_pool.get_client",
        lambda *args, **kwargs: _mock_client(httpx.Response(200, json={})),
    )
    result = siliconflow_asr.transcribe_chunk(opus_file)
    assert result == ""


def test_transcribe_chunk_raises_on_http_error(monkeypatch, opus_file):
    monkeypatch.setattr(settings, "siliconflow_api_key", "test-key")
    monkeypatch.setattr(settings, "siliconflow_base_url", "https://api.siliconflow.cn/v1")
    monkeypatch.setattr(
        "app.integrations.http_pool.get_client",
        lambda *args, **kwargs: _mock_client(httpx.Response(500, json={"error": "server error"})),
    )
    with pytest.raises(httpx.HTTPStatusError):
        siliconflow_asr.transcribe_chunk(opus_file)


def test_transcribe_chunk_sends_bearer_token(monkeypatch, opus_file):
    monkeypatch.setattr(settings, "siliconflow_api_key", "my-secret-key")
    monkeypatch.setattr(settings, "siliconflow_base_url", "https://api.siliconflow.cn/v1")
    captured_headers = {}

    def transport_handler(req: httpx.Request) -> httpx.Response:
        captured_headers.update(req.headers)
        return httpx.Response(200, json={"text": "测试。"})

    client = httpx.Client(transport=httpx.MockTransport(transport_handler))
    monkeypatch.setattr("app.integrations.http_pool.get_client", lambda *args, **kwargs: client)
    siliconflow_asr.transcribe_chunk(opus_file)
    assert captured_headers.get("authorization") == "Bearer my-secret-key"
