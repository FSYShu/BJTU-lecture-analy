# 04 · 关键数据模型设计（SQLite）

> 对应产出清单第 4 项。SQLite 表设计覆盖：用户、课程、课次回放、课程授权、解析任务、转写字幕、重点时间点、课程总结、思维导图记录、课件页。所有 AI 生成内容均记录来源时间戳与来源模型，前端固定展示 AI 标识。

## 一、ER 关系总览

```
users ──< course_authorizations >── courses ──< lectures ──< parse_tasks ──< transcripts
                                         │                         │            └── keypoint
                                         │                         │            └── summary
                                         │                         │            └── mindmap
                                         │                         │            └── courseware_pages
                                         │                         └── (任务状态机)
                                         └── (课程元数据)

admins（独立管理员账号，不与 users 关联）
```

- 一个 `course` 可被授权给多个 `user`（课程级授权，撤回通过删除条目实现）。
- 一个 `course` 可有多个 `lectures`（课次回放），每节回放独立解析。
- 一个 `lecture` 可有多个 `parse_tasks`（重复解析/重试），但同一时刻仅一个进行中。
- 一个 `parse_task` 成功后产出一组 `transcripts`（句级字幕）、`keypoints`（重点）、`summary`（分层总结，单条）、`mindmap`（两级导图，单条）、`courseware_pages`（课件页）。

## 二、表结构定义

### 1. users — 用户

| 字段 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| user_id | TEXT | PK | 学号/教工号（主键，SSO 登录后直接 upsert）|
| role | TEXT | NOT NULL, CHECK in ('student','teacher','admin') | 角色 |
| is_active | BOOLEAN | DEFAULT 1 | 是否启用 |
| platform_cookies | TEXT | | 平台登录 cookies（JSON 字符串）|
| cookies_updated_at | DATETIME | | cookies 更新时间 |
| ve_user_id | INTEGER | | VE 课程平台用户 ID |
| siliconflow_api_key | TEXT | | 用户自定义硅基流动 API Key（加密存储，为空则回退到全局 .env 配置）|
| siliconflow_api_key_updated_at | DATETIME | | API Key 更新时间 |

- SSO 登录成功后按 `user_id` upsert 用户，role 默认 `student`（北交大师生均可看课程）。
- 不存储密码（SSO 认证由平台完成），管理员本地登录走 `admins` 表单独路径。
- `siliconflow_api_key` 通过 `app/security/crypto.py` 加密存储，读取时自动解密。

### 2. admins — 管理员账号

| 字段 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| id | INTEGER | PK, AUTOINCREMENT | 主键 |
| username | TEXT | UNIQUE, NOT NULL | 管理员用户名 |
| hashed_password | TEXT | NOT NULL | bcrypt 哈希密码 |
| is_active | BOOLEAN | DEFAULT 1 | 是否启用 |

- 独立于 `users` 表，管理员通过用户名/密码本地登录（不走 SSO）。
- `role` 属性固定返回 `'admin'`，`user_id` 属性返回 `username`（兼容统一鉴权接口）。

### 3. courses — 课程

| 字段 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| id | INTEGER | PK, AUTOINCREMENT | 主键 |
| title | TEXT | NOT NULL | 课程名 |
| teacher_name | TEXT | | 授课教师 |
| source | TEXT | CHECK in ('platform','manual') | 来源：平台拉取/人工导入 |
| platform_course_id | TEXT | | 课程平台原始 ID（用于去重）|
| course_num | TEXT | | 课程编号 |
| fz_id | TEXT | | 课序号（platform_course_id 最后两位）|
| platform_c_id | INTEGER | | 平台 cId |
| created_at | DATETIME | DEFAULT now | |

- 唯一索引：`(platform_course_id)` 用于重复导入识别（FR-01）。

### 4. lectures — 课次回放

| 字段 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| id | INTEGER | PK, AUTOINCREMENT | 主键 |
| course_id | INTEGER | FK→courses.id, NOT NULL | 所属课程 |
| platform_replay_id | TEXT | NOT NULL | 平台回放 ID |
| video_url | TEXT | NOT NULL | 视频源地址（MP4/FLV/HLS）|
| vga_stream_url | TEXT | | 课件流地址（VGA）|
| teach_time_str | TEXT | | 授课时间描述 |
| class_room | TEXT | | 教室 |
| course_between | TEXT | | 课程节次描述 |
| duration_sec | INTEGER | | 回放时长（秒）|
| created_at | DATETIME | DEFAULT now | |

- 复合唯一索引：`(course_id, platform_replay_id)` 用于同一课程下的回放去重。
- 每节回放对应独立的 AI 解析结果（transcripts/keypoints/summary/mindmap/courseware_pages）。

### 5. course_authorizations — 课程授权（P0，FR-13）

| 字段 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| id | INTEGER | PK, AUTOINCREMENT | 主键 |
| course_id | INTEGER | FK→courses.id, NOT NULL | 课程 |
| user_id | TEXT | FK→users.user_id, NOT NULL | 被授权用户（student）；teacher/admin 默认全权限 |
| granted_by | TEXT | FK→users.user_id | 授权人（teacher/admin）|
| valid_from | DATETIME | NOT NULL | 授权生效时间 |
| created_at | DATETIME | DEFAULT now | |

- 索引：`(course_id)`、`(user_id)`。
- **鉴权查询**：用户访问课程时校验 `course_authorizations` 中存在匹配条目，否则 403（NFR-07）。
- **授权撤回**：通过删除 `course_authorizations` 条目实现，撤回后学生立即失去访问权限。

### 6. parse_tasks — 解析任务（P0，FR-07/14）

| 字段 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| id | INTEGER | PK, AUTOINCREMENT | 主键 |
| course_id | INTEGER | FK→courses.id, NOT NULL | 课程 |
| lecture_id | INTEGER | | 课次回放 ID（关联 lectures.id）|
| initiated_by | TEXT | FK→users.user_id | 发起人 |
| status | TEXT | NOT NULL, CHECK in ('queued','fetching_metadata','extracting_audio','asr_running','llm_running','courseware_running','persisting','succeeded','failed') | 任务状态机 |
| progress | INTEGER | DEFAULT 0 | 进度百分比 0–100 |
| current_step | TEXT | | 当前执行步骤名 |
| error_code | TEXT | | 失败错误码（如 `ASR_TIMEOUT`、`LLM_ERROR`、`DOWNLOAD_FAIL`、`CANCELLED`）|
| error_message | TEXT | | 失败原因（前端展示）|
| retry_count | INTEGER | DEFAULT 0 | 已重试次数 |
| regenerate_target | TEXT | | 单项重试目标（transcript/keypoints/summary/mindmap/courseware），完整解析为 NULL |
| audio_cache_path | TEXT | | 提取音频本地路径（storage/audios）|
| started_at | DATETIME | | 开始执行时间 |
| finished_at | DATETIME | | 完成/失败时间 |
| created_at | DATETIME | DEFAULT now | |

- 索引：`(course_id, status)`、`(status)`、`(lecture_id)` 用于管理员监控。
- **状态机**：`queued → fetching_metadata → extracting_audio → asr_running → llm_running → courseware_running → persisting → succeeded`；任一步异常 → `failed`，记录 `error_code/message`，可发起重试（重置原任务状态，从失败步骤重新开始）。
- **取消机制**：用户取消时标记 `status=failed, error_code=CANCELLED`，`proc_registry.terminate()` 终止 ffmpeg 子进程，ASR 分片循环通过 `cancel_check` 回调检测取消信号。

### 7. transcripts — 转写字幕（P0，FR-03，句级时间戳）

| 字段 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| id | INTEGER | PK | 主键 |
| task_id | INTEGER | FK→parse_tasks.id, NOT NULL | 来源任务 |
| course_id | INTEGER | FK→courses.id, NOT NULL | 课程（冗余，加速查询）|
| lecture_id | INTEGER | | 课次回放 ID |
| seq_index | INTEGER | NOT NULL | 句序号 |
| text | TEXT | NOT NULL | 句文本 |
| start_sec | REAL | NOT NULL | 句起始时间（秒，浮点）|
| end_sec | REAL | NOT NULL | 句结束时间（秒）|
| source_model | TEXT | | 来源模型（如 `siliconflow-asr`）|
| generated_at | DATETIME | DEFAULT now | AI 生成时间戳 |
| revised_text | TEXT | | 人工校正文本（P1-01）|
| revised_by | TEXT | FK→users.user_id | 校正人（P1）|

- 索引：`(course_id, start_sec)` 用于按播放进度查询当前字幕。
- **跳转约束**：`start_sec` 与原视频时间对齐，偏差 ≤ `TIMESTAMP_TOLERANCE_SEC`（2 秒，NFR-02）。

### 8. keypoints — 重点时间点（P0，FR-04）

| 字段 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| id | INTEGER | PK | 主键 |
| task_id | INTEGER | FK→parse_tasks.id, NOT NULL | 来源任务 |
| course_id | INTEGER | FK→courses.id, NOT NULL | 课程 |
| lecture_id | INTEGER | | 课次回放 ID |
| user_id | TEXT | FK→users.user_id | 解析发起人（LLM 结果按用户隔离）|
| seq_index | INTEGER | NOT NULL | 按时间排序序号 |
| title | TEXT | NOT NULL | 重点名称（如"傅里叶变换定义"）|
| category | TEXT | CHECK in ('concept','formula','example','exam_point') | 类型：概念/公式/例题/考点 |
| summary | TEXT | | 一句话摘要 |
| timestamp_sec | REAL | NOT NULL | 对应视频时间点（秒）|
| source_model | TEXT | | 来源模型（如 `qwen3-8b`）|
| source_transcript_ids | TEXT | | 关联转写句 ID（JSON 数组，溯源）|
| generated_at | DATETIME | DEFAULT now | |

- 索引：`(course_id, timestamp_sec)`、`(course_id, category)`、`(lecture_id, user_id)`。
- 约束：`0 ≤ timestamp_sec ≤ lectures.duration_sec`（AC-03-03）。
- **按用户隔离**：同一回放的不同用户解析结果独立存储，清除旧数据时按 `lecture_id + user_id` 删除，避免一个用户的解析覆盖另一个用户的结果。
- **平台知识点复用**：平台 API 3 返回的已有知识点（zsd）可直接写入本表，设 `source_model='platform-zsd'`，与 LLM 生成的重点并存展示。

### 9. summaries — 课程总结（P0，FR-05，分层）

| 字段 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| id | INTEGER | PK | 主键 |
| task_id | INTEGER | FK→parse_tasks.id, NOT NULL | 来源任务 |
| course_id | INTEGER | FK→courses.id, NOT NULL | 课程 |
| lecture_id | INTEGER | | 课次回放 ID |
| user_id | TEXT | FK→users.user_id | 解析发起人（LLM 结果按用户隔离）|
| overview | TEXT | | 课程概览 |
| chapter_points | TEXT | | 章节要点（JSON 数组：[{chapter, points:[]}]) |
| key_details | TEXT | | 重点详解（JSON 数组）|
| review_hints | TEXT | | 复习提示（JSON 数组）|
| source_model | TEXT | | 来源模型 |
| generated_at | DATETIME | DEFAULT now | |

- 索引：`(lecture_id, user_id)`。
- **按用户隔离**：同一回放的不同用户解析结果独立存储，清除旧数据时按 `lecture_id + user_id` 删除。
- 内容**仅基于本节转写**生成，`source_model` 记录来源，前端展示 AI 标识（防幻觉）。

### 10. mindmaps — 思维导图记录（P0，FR-06，两级）

| 字段 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| id | INTEGER | PK | 主键 |
| task_id | INTEGER | FK→parse_tasks.id, NOT NULL | 来源任务 |
| course_id | INTEGER | FK→courses.id, NOT NULL | 课程 |
| lecture_id | INTEGER | | 课次回放 ID |
| user_id | TEXT | FK→users.user_id | 解析发起人（LLM 结果按用户隔离）|
| root_topic | TEXT | NOT NULL | 中心节点：课程主题 |
| nodes | TEXT | NOT NULL | 两级结构 JSON：[{module, knowledge_points:[{name, timestamp_sec}]}] |
| source_model | TEXT | | 来源模型 |
| generated_at | DATETIME | DEFAULT now | |

- 索引：`(lecture_id, user_id)`。
- **按用户隔离**：同一回放的不同用户解析结果独立存储，清除旧数据时按 `lecture_id + user_id` 删除。
- **两级结构**：课程主题 → 知识模块 → 知识点。知识点可携带 `timestamp_sec`，点击跳转视频。
- 不做跨课程知识图谱（MVP 范围外）。

### 11. courseware_pages — 课件页（P0，FR-20/P0-10）

| 字段 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| id | INTEGER | PK | 主键 |
| task_id | INTEGER | FK→parse_tasks.id, NOT NULL | 来源任务 |
| course_id | INTEGER | FK→courses.id, NOT NULL | 课程 |
| lecture_id | INTEGER | NOT NULL | 课次回放 ID |
| page_no | INTEGER | NOT NULL | 页序号 |
| image_path | TEXT | NOT NULL | 课件页图片路径（storage/courseware）|
| start_sec | REAL | NOT NULL | 对应视频起始时间（秒）|
| end_sec | REAL | | 对应视频结束时间（秒）|
| phash | TEXT | | 感知哈希值（去重用）|
| width | INTEGER | | 图片宽度 |
| height | INTEGER | | 图片高度 |
| ocr_text | TEXT | | OCR 提取的文字内容 |
| created_at | DATETIME | DEFAULT now | |

- 复合唯一索引：`(lecture_id, page_no)`。
- **pHash 去重**：相邻帧相似度超过 `COURSEWARE_SIMILARITY_THRESHOLD`（默认 0.85）时跳过，连续相同帧 ≥ `COURSEWARE_MIN_CONSECUTIVE_FRAMES`（默认 2）才保留。
- **跳转联动**：课件页携带 `start_sec`，前端点击后调用 `player.currentTime(t)` 跳转视频对应位置。

## 三、P1 扩展表（仅设计，MVP 不建表）

| 表 | 用途 | 对应 P1 |
| --- | --- | --- |
| `terms` | 课程专业术语库 | P1-01 |
| `transcript_revisions` | 转写/重点/总结人工校正记录 | P1-01 |
| `exports` | 导出文件记录（SRT/VTT/MD/图片）| P1-02/03 |
| `notes` / `bookmarks` | 个人笔记与书签 | P1-06 |
| `quizzes` | 复习题（教师确认后发布）| P1-04 |
| `feedbacks` | 用户反馈与建议 | P1-08 |

## 四、初始化与索引

- 建表脚本：`backend/scripts/init_db.py`，使用 `app/db/base.py` 的 metadata.create_all。
- **轻量迁移**：`init_db.py` 内含 `_ADDED_COLUMNS` 机制，检测新增列并自动 `ALTER TABLE ADD COLUMN`。
- SQLite 启用 `WAL` 模式（`PRAGMA journal_mode=WAL`）提升并发读。
- 关键查询索引已在上表标注，保证按课程 + 时间点查询的低延迟。