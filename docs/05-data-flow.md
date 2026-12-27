# 05 · 异步解析任务完整数据流

> 对应产出清单第 5 项。描述从拉取回放元数据到持久化全部结构化结果的端到端数据流，含状态流转、失败隔离、重试、取消与缓存清理。

## 一、触发入口

```
学生/管理员 → POST /api/v1/platform/parse-replay
             → task_service.create_task(course_id, lecture_id, user_id)
             → 写入 parse_tasks(status='queued')
             → BackgroundTasks.add_task(parse_worker.run, task_id)
             → 立即返回 {task_id, status:'queued'}（前端 SSE 查进度）
```

- 使用 FastAPI `BackgroundTasks`（MVP 不引入 RabbitMQ/Redis）。
- 同一课次若已有进行中任务，拒绝重复创建并提示。
- 支持 `force=true` 跳过复用检查，用于重新生成场景。

## 二、流水线六步数据流

`parse_worker.run(task_id)` 调用 `pipeline/orchestrator.py`，依次执行六个步骤。每步更新 `parse_tasks.status` 与 `current_step`，任一步异常 → `failed`。每个阶段切换点调用 `_check_cancelled()` 检测取消信号。

```
┌─────────────────────────────────────────────────────────────────────┐
│ Step 1/6  拉取回放元数据   pipeline/steps/metadata.py                  │
│   输入: course_id / lecture_id                                       │
│   前置: 若服务器在校外，先校园 VPN 连入校园网                          │
│   动作: integrations/platform.py                                       │
│         ① sso_login() → Playwright 登录 SSO，导出 Cookie 给 httpx     │
│         ② list_replay_courses() API1 拉课次列表                        │
│         ③ get_stream_map()   API2 取三路 HLS(教师/学生/课件)           │
│   产物: course/lecture 元数据更新；video_url=教师流 HLS                │
│   状态: queued → fetching_metadata（metadata 子步骤）                    │
│   失败: SSO_FAIL / PLATFORM_UNREACHABLE → failed                       │
│   取消: _check_cancelled() 在进入前检查                                │
│                                                                      │
│   ★ 同时启动课件页提取异步线程（与主流程并行，见 Step 6）              │
└──────────────────────────┬──────────────────────────────────────────┘
                           ▼
┌─────────────────────────────────────────────────────────────────────┐
│ Step 2/6  音频提取        pipeline/steps/download.py                   │
│   输入: 教师流 HLS URL (teaStreamHlsUrl，三路中音轨最清晰)             │
│   动作: ffmpeg 直接从 URL 提取音频 → 16kHz 单声道 Opus 24kbps          │
│         跳过完整视频下载，大幅减少 I/O 和 CPU 占用                     │
│         ffmpeg 子进程注册到 proc_registry，取消时可终止                 │
│         音频按 replay_id 命名，支持跨任务复用                          │
│   产物: storage/audios/{replay_id}.opus → audio_cache_path             │
│   状态: → extracting_audio                                             │
│   失败: DOWNLOAD_FAIL / DOWNLOAD_TIMEOUT → failed                      │
│   取消: proc_registry.terminate() 终止 ffmpeg；was_killed() 检测       │
│   复用: 若已有缓存音频文件（按 replay_id 查找），跳过此步              │
└──────────────────────────┬──────────────────────────────────────────┘
                           ▼
┌─────────────────────────────────────────────────────────────────────┐
│ Step 3/6  硅基流动 ASR 转写 pipeline/steps/asr.py                        │
│   输入: audio_cache_path (FLAC)                                       │
│   动作: integrations/vad_asr.py 本地 ffmpeg 静音检测分句              │
│         → 分片并行上传 integrations/siliconflow_asr.py                │
│         → SenseVoiceSmall 模型转写                                    │
│         cancel_check 回调在每个分片边界检测取消信号                      │
│   产物: List[{seq_index, text, start_sec, end_sec}]                    │
│   状态: → asr_running                                                  │
│   重试: pipeline/retry.py 指数退避，最多 SILICONFLOW_ASR_MAX_RETRY 次  │
│   失败: ASR_TIMEOUT / ASR_ERROR → failed                               │
│   取消: cancel_check() 在分片提交前和完成后检测，抛 StepError(CANCELLED)│
│   降级: 多次重试仍失败 → 标记 failed，保留已下载视频，提示用户重试      │
│   复用: 同一回放已有 transcript 时跳过此步（跨用户共享）                │
│   平台字幕: VTT 覆盖率 ≥ VTT_MIN_COVERAGE 时直接复用，不走 ASR         │
└──────────────────────────┬──────────────────────────────────────────┘
                           ▼
┌─────────────────────────────────────────────────────────────────────┐
│ Step 4/6  大模型语义解析   pipeline/steps/llm.py                        │
│   输入: 转写文本（按时间分段）                                         │
│   动作: 调用 integrations/siliconflow_llm.py，并行/串行生成：          │
│         - 重点时间点（concept/formula/example/exam_point）             │
│         - 分层课程总结（概览/章节要点/重点详解/复习提示）               │
│         - 两级思维导图（主题—模块—知识点，节点带时间戳）               │
│   约束: 仅基于本节转写生成；每条结果记录 source_model + generated_at   │
│   产物: keypoints / summary / mindmap 结构化对象                       │
│   状态: → llm_running                                                  │
│   重试: 最多 SILICONFLOW_LLM_MAX_RETRY 次                              │
│   失败: LLM_TIMEOUT / LLM_ERROR → failed                               │
│   取消: cancel_check 回调在每个子任务完成后检测                         │
│   部分失败: LLM 子任务部分失败时，已完成的结果先落库，                  │
│            任务标记 failed + LLM_PARTIAL_FAIL 供重试                    │
└──────────────────────────┬──────────────────────────────────────────┘
                           ▼
┌─────────────────────────────────────────────────────────────────────┐
│ Step 5/6  持久化结构化结果 pipeline/steps/persist.py                    │
│   输入: 转写 + 重点 + 总结 + 导图                                      │
│   动作: 事务写入 transcripts / keypoints / summaries / mindmaps       │
│         全部带 source_model, generated_at                              │
│         transcripts 按 lecture_id 共享（ASR 结果可复用）               │
│         keypoints/summaries/mindmaps 按 lecture_id+user_id 隔离        │
│   状态: → persisting → succeeded                                       │
│   失败: PERSIST_FAIL → 回滚，标记 failed                               │
└──────────────────────────┬──────────────────────────────────────────┘
                           ▼
                    任务完成，触发缓存清理

┌─────────────────────────────────────────────────────────────────────┐
│ Step 6/6  课件页提取（并行线程） pipeline/steps/courseware.py           │
│   在 Step 1 后立即启动独立线程，与 Step 2-5 并行运行                   │
│   输入: 课件流视频地址（vga_stream_url）                               │
│   动作: ffmpeg 按 COURSEWARE_FRAME_INTERVAL(2s) 抽帧                  │
│         → Pillow + imagehash 计算 pHash 去重                           │
│         → 连续帧 ≥ COURSEWARE_MIN_CONSECUTIVE_FRAMES(2) 才保留         │
│         → OCR 提取文字 → storage/courseware/{task_id}_page_{n}.png    │
│   状态: 子进度通过 task_progress_store.update_sub_progress 更新       │
│   失败: COURSEWARE_FAIL → 非阻塞降级，不影响主解析流程                  │
│   取消: cancel_check() 在抽帧间隙检测                                   │
│   超时: 主任务完成后等待最多 600s，超时后台继续运行                     │
└─────────────────────────────────────────────────────────────────────┘
```

## 三、状态机

```
queued ──→ fetching_metadata ──→ extracting_audio ──→ asr_running ──→ llm_running ──→ persisting ──→ succeeded
   │            │                │                   │                │                    │
   └────────────┴────────────────┴───────────────────┴────────────────┴────────────────────┴──→ failed
                                                                                                                           │
                                                                                                   用户发起重试 → 重置原任务状态，从失败步骤重新开始
                                                                                                   用户取消 → status=failed, error_code=CANCELLED
```

- 状态查询接口：`GET /api/v1/tasks/{id}` 返回 `status/progress/current_step/error_code/error_message`。
- 失败任务**不影响其他课程**：每个 BackgroundTasks 任务独立 try/except，异常仅更新自身状态（NFR-05/06）。
- **取消机制**：`POST /api/v1/tasks/{id}/cancel` 标记 `status=failed, error_code=CANCELLED`；`proc_registry.terminate()` 终止 ffmpeg 子进程；ASR 分片循环通过 `cancel_check` 回调检测取消信号，在分片边界立即终止。
- **课件页提取非阻塞**：Step 6 在独立线程中并行运行，失败时降级跳过，不影响主解析流程（transcripts/keypoints/summary/mindmap 正常持久化）。
- **步骤级并发控制**：各步骤独立信号量排队（`TASK_AUDIO_MAX_CONCURRENCY`、`TASK_COURSEWARE_MAX_CONCURRENCY`、ASR 按 api_key 隔离限流），一个步骤释放后排队任务立即开始。

## 四、失败重试

```
学生 → POST /api/v1/tasks/{id}/retry
      → 校验原任务 status='failed'
      → 重置原任务 status='queued', retry_count+=1
      → BackgroundTasks.add_task(parse_worker.run, task_id)
```

- 重试复用已下载的音频缓存（按 `replay_id` 查找），跳过 Step 2，从失败步骤重新开始。
- **ASR 结果跨用户复用**：同一回放已有 transcript 时，跳过音频提取和 ASR，所有用户共享同一份转写结果。
- **LLM 结果按用户隔离**：keypoints/summaries/mindmaps 按 `lecture_id + user_id` 独立存储，一个用户的解析不会覆盖另一个用户的结果。
- **部分失败重试**：LLM 部分子任务失败时（`LLM_PARTIAL_FAIL`），已完成的结果已落库，重试时只重新生成缺失的子项。

## 五、缓存清理策略

| 时机 | 动作 | 配置 |
| --- | --- | --- |
| 任务成功且 `CLEANUP_AUDIO_AFTER_TASK=true` | 立即删除 `storage/audios/{replay_id}.opus` | `.env` |
| 任务成功 | 保留音频缓存（供重试/再解析），按保留天数清理 | `CACHE_RETENTION_DAYS` |
| 定时/手动 `scripts/cleanup_cache.py` | 清理超过 `CACHE_RETENTION_DAYS` 的 audios/courseware/exports | `CACHE_RETENTION_DAYS` |
| 任务失败 | **不删除**已提取音频，供重试复用 | — |

- 清理逻辑在 `app/core/cleanup.py`，日志记录删除文件。
- 已持久化到 SQLite 的解析结果**不受缓存清理影响**，刷新页面不丢失（FR-08）。

## 六、前端联动数据流

```
GET /api/v1/lectures/{id}/transcripts  → 字幕列表（按 start_sec，跨用户共享）
GET /api/v1/lectures/{id}/keypoints    → 重点列表（按 timestamp_sec，按 user_id 过滤）
GET /api/v1/lectures/{id}/summary      → 分层总结（按 user_id 过滤）
GET /api/v1/lectures/{id}/mindmap      → 两级导图（按 user_id 过滤）
GET /api/v1/lectures/{id}/courseware   → 课件页列表（按 start_sec 排序）
GET /api/v1/lectures/{id}/overview     → 聚合端点（keypoints/summary/mindmap 按 user_id 过滤，transcript 跨用户共享）
```

- **字幕（transcript）跨用户共享**：同一回放只需一次 ASR，所有用户复用同一份转写结果。
- **AI 解析结果（keypoints/summary/mindmap）按用户隔离**：每个用户看到的是自己的解析结果，不会被其他用户的解析操作覆盖。

前端 ArtPlayer 播放器监听 `timeupdate`，按当前进度高亮字幕/重点；用户点击字幕句/重点/导图节点/课件页 → `player.currentTime(t)`，偏差 ≤ 2 秒。所有 AI 内容展示 `AI 生成` 标识。