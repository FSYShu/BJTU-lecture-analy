# 性能瓶颈分析与多 Key LLM 并发优化方案

> 基于 2026-12-23 生产日志实测数据，定位解析任务耗时瓶颈，并给出多 API Key 并发优化方案。

---

## 一、日志实测耗时

### 完整任务耗时拆解

#### Task 788（完整任务，无并发竞争）

| 步骤 | 时间段 | 耗时 | 备注 |
|---|---|---|---|
| 音频提取 | 13:54:53 → 13:54:53 | ~0s（缓存复用） | flac 已存在 |
| ASR 转写 | 13:54:53 → 14:14:34 | **19分41秒** | 1358 片段，4 并发 |
| 课件页提取 | 跳过 | — | |
| LLM 语义解析 | 14:14:34 → 14:27:17 | **12分43秒** (762.6s) | 3 子任务串行，7 次调用 |
| **总计** | | **~32 分钟** | |

#### Task 789（完整任务，与 790 并发竞争）

| 步骤 | 时间段 | 耗时 | 备注 |
|---|---|---|---|
| 音频提取 | 14:07:49 → 14:10:15 | 2分26秒 | |
| ASR 转写 | 14:10:16 → 14:23:32 | **13分16秒** | 1281 片段，4 并发 |
| 课件页提取 | 14:23:32 → 14:35:09 | **11分37秒** | ffmpeg 抽帧超时 600s |
| LLM 语义解析 | 14:35:09 → 15:08:59 | **33分50秒** (2029.7s) | 与 790 争抢 `_REQUEST_SLOTS(1)` |
| **总计** | | **~61 分钟** | |

#### Task 790（完整任务，与 789 并发竞争）

| 步骤 | 时间段 | 耗时 | 备注 |
|---|---|---|---|
| 音频提取 | 14:27:17 → 14:30:03 | 2分45秒 | |
| ASR 转写 | 14:30:04 → 14:40:06 | **10分02秒** | 1363 片段，4 并发 |
| 课件页提取 | 14:40:07 → 14:51:13 | **11分06秒** | |
| LLM 语义解析 | 14:51:13 → 15:13:56 | **22分42秒** (1362.4s) | 与 789 争抢 `_REQUEST_SLOTS(1)` |
| **总计** | | **~46 分40秒** | |

#### Task 786（部分复用，只生成 summary + mindmap）

| 步骤 | 耗时 | 备注 |
|---|---|---|
| LLM 语义解析 | **16分33秒** (992.8s) | 2 子任务串行，并发=1 |

---

## 二、瓶颈定位

### 🔴 #1 LLM 串行 + 并发竞争（最大瓶颈）

**根因：** `_REQUEST_SLOTS = BoundedSemaphore(1)` 是全局唯一锁，所有 LLM 请求排队通过。

| 场景 | LLM 耗时 | 原因 |
|---|---|---|
| Task 788（无竞争） | 762.6s (12.7min) | 3 子任务串行，7 次调用 |
| Task 789（与 790 竞争） | 2029.7s (33.8min) | 两任务争抢同一 `_REQUEST_SLOTS(1)` |
| Task 790（与 789 竞争） | 1362.4s (22.7min) | 同上 |
| Task 786（只做 2 项） | 992.8s (16.5min) | 2 子任务串行 |

**关键发现：** 两个任务并发时，LLM 耗时从 12.7 分钟暴涨到 33.8 分钟——因为 `_REQUEST_SLOTS` 是全局信号量，两个任务的 LLM 请求互相阻塞。

**配置（`.env`）：**

```env
SILICONFLOW_LLM_TASK_WORKERS=1   # 三个子任务串行
SILICONFLOW_LLM_WORKERS=1        # 分段 map 串行
SILICONFLOW_LLM_MAX_CONCURRENCY=1 # 全局只有 1 个在飞请求
```

注释说明："全部设 1：等价串行，规避 Qwen3-8B 免费层限流（并行 9 请求触发 429）"。

### 🔴 #2 ASR 片段过多 + 全局限流

| 任务 | 片段数 | ASR 耗时 | 每片段均耗 |
|---|---|---|---|
| 788 | 1358 | 19分41秒 | 0.87s/片段 |
| 789 | 1281 | 13分16秒 | 0.62s/片段 |
| 790 | 1363 | 10分02秒 | 0.44s/片段 |

**根因：** `VAD_MAX_CHUNK_SEC=5` 导致每 5 秒一个片段，一节课（~7000s）产生 1300+ 片段。`_throttle()` 全局锁（`MIN_INTERVAL=0.3s`）使 4 并发线程共享一个请求间隔，实际速率被压到 3.3 次/秒。

### 🟡 #3 课件页提取

稳定在 **11 分钟左右**，ffmpeg 抽帧超时 600s，1278 帧需逐帧处理 pHash + 相似度比较。

---

## 三、多 Key LLM 并发优化方案

### 核心思路

当前 `_REQUEST_SLOTS = BoundedSemaphore(1)` 是全局唯一锁，所有 LLM 请求（3 子任务 × N 分段）都排队通过这一个锁。多 Key 方案的核心是**每个 Key 拥有独立的信号量**，子任务/分段各用不同 Key，彻底消除锁竞争。

### 改动文件清单

| 文件 | 改动 | 行数预估 |
|---|---|---|
| `.env` | 新增 `SILICONFLOW_API_KEYS` | +2 行 |
| `config.py` | 新增多 Key 解析 | +8 行 |
| `http_pool.py` | 多 Key 独立 client | +25 行 |
| `siliconflow_llm.py` | 独立信号量 + Key 分配 | +30 行 |
| `pipeline/steps/llm.py` | 子任务传入 key_index | +5 行 |

**不改动的文件：** `orchestrator.py`、`concurrency.py`、`siliconflow_asr.py`、`vad_asr.py`

### 具体改动

#### 1. `.env` — 新增配置

```env
# 多 Key 并发：逗号分隔，每个 Key 独立限流计数
# 留空则回退到单 Key 模式（SILICONFLOW_API_KEY）
SILICONFLOW_API_KEYS=sk-key1,sk-key2,sk-key3
```

同时调整并发参数（有了多 Key 就不再需要串行）：

```env
SILICONFLOW_LLM_TASK_WORKERS=3     # 三子任务并行（各用 1 个 Key）
SILICONFLOW_LLM_WORKERS=3          # 分段 map 并行（轮转 Key）
SILICONFLOW_LLM_MAX_CONCURRENCY=1  # 每 Key 在飞请求上限（保留防 429）
```

#### 2. `config.py` — 解析多 Key

```python
# 新增字段
siliconflow_api_keys: str = ""  # 逗号分隔，留空则回退到单 Key

# 新增 property
@property
def api_key_list(self) -> list[str]:
    """多 Key 列表；未配置时回退到单 Key。"""
    keys = [k.strip() for k in self.siliconflow_api_keys.split(",") if k.strip()]
    return keys or [self.siliconflow_api_key]
```

#### 3. `http_pool.py` — 多 Key 独立 client

```python
_clients: dict[int, httpx.Client] = {}

def get_client(key_index: int = 0) -> httpx.Client:
    """返回对应 Key 的共享客户端，每个 Key 独立连接池。"""
    if key_index not in _clients:
        with _lock:
            if key_index not in _clients:
                keys = settings.api_key_list
                key = keys[key_index % len(keys)]
                _clients[key_index] = _build(key)
    return _clients[key_index]

def _build(api_key: str) -> httpx.Client:
    """创建带指定 Authorization header 的 client。"""
    limits = httpx.Limits(...)
    return httpx.Client(
        timeout=...,
        limits=limits,
        headers={
            "User-Agent": f"{settings.app_name}/1.0",
            "Authorization": f"Bearer {api_key}",  # Key 绑在 client 上
        },
    )
```

**关键点：** Authorization header 从请求时传入改为绑定到 client，`_chat()` 不再需要手动拼 header。

#### 4. `siliconflow_llm.py` — 独立信号量 + Key 分配

```python
# 替换原来的单个 _REQUEST_SLOTS
_KEYS = settings.api_key_list
_NUM_KEYS = len(_KEYS)
_REQUEST_SLOTS = [
    threading.BoundedSemaphore(max(1, settings.siliconflow_llm_max_concurrency))
    for _ in range(_NUM_KEYS)
]

# Key 分配策略：子任务按固定索引，分段 map 按轮转
def _key_for_subtask(subtask_index: int) -> int:
    """三个子任务（keypoints/summary/mindmap）各分配独立 Key。"""
    return subtask_index % _NUM_KEYS

def _key_for_chunk(chunk_index: int, subtask_key: int) -> int:
    """分段 map 在子任务 Key 基础上轮转。"""
    return (subtask_key + chunk_index) % _NUM_KEYS
```

`_chat()` 改动：

```python
def _chat(user_prompt: str, key_index: int = 0) -> str:
    url = settings.siliconflow_base_url.rstrip("/") + _CHAT_PATH
    client = http_pool.get_client(key_index)  # header 已绑定在 client 上
    with _REQUEST_SLOTS[key_index]:           # 独立信号量
        resp = client.post(url, json=payload, timeout=timeout)
        ...
```

`_chat_json()` 透传 `key_index`：

```python
def _chat_json(user_prompt: str, key_index: int = 0) -> dict:
    content = _chat(user_prompt, key_index=key_index)
    ...
```

三个子任务函数（`extract_keypoints`/`generate_summary`/`generate_mindmap`）接收 `key_index`，分段 map 内轮转：

```python
def extract_keypoints(transcript_text: str, course_title: str, key_index: int = 0) -> list[dict]:
    chunks = _split_chunks(transcript_text)
    def _extract(index: int, chunk: str) -> list[dict]:
        chunk_key = _key_for_chunk(index, key_index)  # 轮转 Key
        payload = _chat_json(_keypoint_prompt(...), key_index=chunk_key)
        ...
    for items in map_ordered(_extract, chunks, settings.siliconflow_llm_workers, ...):
        ...
```

#### 5. `pipeline/steps/llm.py` — 子任务传入 key_index

```python
# 当前代码（llm.py:107）：
futures = {executor.submit(func, text, course.title): key for _, key, func in jobs}

# 改为：
futures = {
    executor.submit(func, text, course.title, _key_for_subtask(i)): key
    for i, (_, key, func) in enumerate(jobs)
}
```

### Key 分配矩阵

以 3 个 Key 为例：

```
子任务分配：
  重点时间点 → Key 0（信号量 0）
  分层总结   → Key 1（信号量 1）
  思维导图   → Key 2（信号量 2）

分段 map 轮转（以重点为例，3 段）：
  段 1 → Key 0
  段 2 → Key 1
  段 3 → Key 2

两任务并发：
  Task A 重点 → Key 0 | Task B 重点 → Key 0（同 Key 串行，但 A/B 不同子任务用不同 Key）
  Task A 总结 → Key 1 | Task B 总结 → Key 1
  Task A 导图 → Key 2 | Task B 导图 → Key 2
```

**最坏情况：** 同 Key 的两个请求串行等待，但不同 Key 的请求完全并行。3 个 Key 时，两任务并行的 LLM 耗时从 33.8min 降到约 **8-10min**。

### 回退兼容

- `SILICONFLOW_API_KEYS` 留空 → `api_key_list` 回退到 `[siliconflow_api_key]`，行为与当前完全一致
- `_NUM_KEYS=1` 时所有信号量退化为同一个，等价于当前的单锁模式

---

## 四、预期收益

### LLM 阶段（当前最大瓶颈）

| 场景 | 当前（单 Key） | 3 Key 优化后 | 原理 |
|---|---|---|---|
| 单任务 LLM | 12.7min (762s) | **~4min** | 3 子任务各用独立 Key，真正并行 |
| 两任务并发 LLM | 33.8min (2029s) | **~8-10min** | 各任务子任务独立 Key，不争抢锁 |
| 分段 map（3 段） | 串行 3 次×30s=90s | **并行 ~30s** | 3 段各用 1 个 Key |

### 总耗时对比

| 阶段 | 当前（单 Key） | 3 Key 优化后 |
|---|---|---|
| 音频提取 | 2.5min | 2.5min（不变） |
| ASR 转写 | 10-20min | 10-20min（不变，需单独优化） |
| 课件页提取 | 11min | 11min（不变） |
| LLM 解析 | 12.7-33.8min | **4-10min** |
| **总计** | **46-61min** | **~28-35min** |

### 进一步优化（ASR + 课件，不在本次范围）

| 优化项 | 配置 | 预期收益 |
|---|---|---|
| `VAD_MAX_CHUNK_SEC=5→15` | 减少片段数 1300→430 | ASR 耗时降 60%+ |
| `SILICONFLOW_ASR_MIN_INTERVAL=0.3→0.1` | 降低限流等待 | ASR 耗时降 20% |
| ASR 多 Key（4 个线程各用独立 Key） | 去掉全局限流 | ASR 耗时降 70%+ |

如果同时优化 ASR，总耗时可进一步降到 **~20-25min**。