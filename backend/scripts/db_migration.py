"""数据库迁移脚本：由 deploy.sh 在部署时自动检测并执行。

每次需要数据库迁移时，将迁移逻辑写入此文件，部署后自动清空。
脚本在容器内执行，可使用 SQLAlchemy 和项目配置。

当前迁移内容：
1. 删除 users.platform_user_id 列（与 user_id 重复）
2. 删除 transcripts.ai_generated 列（已移除前端标识显示）
3. 删除 courses.session_label / duration_sec / video_format / platform_replay_id 列（回放属性，不属于课程）
4. 删除 courses.video_url 列（video_url 已移至 lectures 表）
5. 删除 keypoints/summaries/mindmaps.ai_generated 列（字段已移除）
6. 删除 parse_tasks.parent_task_id / video_cache_path 列（字段已移除）
7. 修复所有时间字段数据：UTC → 本地时间（+8小时）
8. 修复 courses.fz_id：从完整 platform_course_id 改为最后两位（课序号）
9. 重建 keypoints/summaries/mindmaps 表，为 user_id 添加 FK 约束和索引
10. 将 storage/audios/ 中的 WAV 文件压缩为 FLAC（16bit），更新 audio_cache_path
"""

import subprocess
from pathlib import Path

from sqlalchemy import inspect, text

from app.db.session import engine


def column_exists(table: str, column: str) -> bool:
    insp = inspect(engine)
    cols = {c["name"] for c in insp.get_columns(table)}
    return column in cols


def run() -> None:
    with engine.begin() as conn:
        # 1. 删除 users.platform_user_id 列
        if column_exists("users", "platform_user_id"):
            conn.execute(text("ALTER TABLE users DROP COLUMN platform_user_id"))
            print("[migration] 已删除 users.platform_user_id 列")

        # 2. 删除 transcripts.ai_generated 列
        if column_exists("transcripts", "ai_generated"):
            conn.execute(text("ALTER TABLE transcripts DROP COLUMN ai_generated"))
            print("[migration] 已删除 transcripts.ai_generated 列")

        # 3. 删除 courses 表冗余列（回放属性，不属于课程）
        for col in ["session_label", "duration_sec", "video_format", "platform_replay_id"]:
            if column_exists("courses", col):
                conn.execute(text(f"ALTER TABLE courses DROP COLUMN {col}"))
                print(f"[migration] 已删除 courses.{col} 列")

        # 4. 删除 courses.video_url 列（video_url 已移至 lectures 表）
        if column_exists("courses", "video_url"):
            conn.execute(text("ALTER TABLE courses DROP COLUMN video_url"))
            print("[migration] 已删除 courses.video_url 列")

        # 5. 删除 course_authorizations 表中已移除的列
        for col in ["valid_until", "is_revoked", "revoked_at"]:
            if column_exists("course_authorizations", col):
                conn.execute(text(f"ALTER TABLE course_authorizations DROP COLUMN {col}"))
                print(f"[migration] 已删除 course_authorizations.{col} 列")

        # 5. 删除 keypoints/summaries/mindmaps.ai_generated 列
        for table in ["keypoints", "summaries", "mindmaps"]:
            if column_exists(table, "ai_generated"):
                conn.execute(text(f"ALTER TABLE {table} DROP COLUMN ai_generated"))
                print(f"[migration] 已删除 {table}.ai_generated 列")

        # 6. 删除 parse_tasks.parent_task_id / video_cache_path 列
        #    parent_task_id 被 FK 自引用，SQLite 不允许直接 DROP，需重建表
        if column_exists("parse_tasks", "parent_task_id") or column_exists("parse_tasks", "video_cache_path"):
            conn.execute(text(
                "CREATE TABLE _parse_tasks_new ("
                "id INTEGER NOT NULL, "
                "course_id INTEGER NOT NULL, "
                "lecture_id INTEGER, "
                "initiated_by VARCHAR(64), "
                "status VARCHAR(24) NOT NULL, "
                "progress INTEGER NOT NULL, "
                "current_step VARCHAR(48), "
                "error_code VARCHAR(48), "
                "error_message VARCHAR(512), "
                "retry_count INTEGER NOT NULL, "
                "audio_cache_path VARCHAR(512), "
                "started_at DATETIME, "
                "finished_at DATETIME, "
                "created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, "
                "PRIMARY KEY (id), "
                "FOREIGN KEY(course_id) REFERENCES courses (id), "
                "FOREIGN KEY(initiated_by) REFERENCES users (user_id))"
            ))
            conn.execute(text(
                "INSERT INTO _parse_tasks_new "
                "(id, course_id, lecture_id, initiated_by, status, progress, "
                "current_step, error_code, error_message, retry_count, "
                "audio_cache_path, started_at, finished_at, created_at) "
                "SELECT id, course_id, lecture_id, initiated_by, status, progress, "
                "current_step, error_code, error_message, retry_count, "
                "audio_cache_path, started_at, finished_at, created_at "
                "FROM parse_tasks"
            ))
            conn.execute(text("DROP TABLE parse_tasks"))
            conn.execute(text("ALTER TABLE _parse_tasks_new RENAME TO parse_tasks"))
            conn.execute(text("CREATE INDEX ix_parse_tasks_lecture_id ON parse_tasks (lecture_id)"))
            conn.execute(text("CREATE INDEX ix_parse_tasks_status ON parse_tasks (status)"))
            conn.execute(text("CREATE INDEX ix_parse_tasks_course_id ON parse_tasks (course_id)"))
            print("[migration] 已删除 parse_tasks.parent_task_id / video_cache_path 列（重建表）")

        # 7. 修复时间字段数据：UTC → 本地时间（+8小时）
        #    之前代码用 datetime.now(timezone.utc) 和 func.now()（SQLite 返回 UTC）写入，
        #    现已改为 datetime.now() 和 datetime('now', 'localtime')，旧数据需补 8 小时。
        time_fixes = [
            ("users", "cookies_updated_at"),
            ("parse_tasks", "started_at"),
            ("parse_tasks", "finished_at"),
            ("parse_tasks", "created_at"),
            ("course_authorizations", "valid_from"),
            ("course_authorizations", "created_at"),
            ("courses", "created_at"),
            ("lectures", "created_at"),
            ("transcripts", "generated_at"),
            ("keypoints", "generated_at"),
            ("summaries", "generated_at"),
            ("mindmaps", "generated_at"),
        ]
        for table, column in time_fixes:
            if not column_exists(table, column):
                continue
            result = conn.execute(text(
                f"UPDATE {table} SET {column} = datetime({column}, '+8 hours') "
                f"WHERE {column} IS NOT NULL"
            ))
            if result.rowcount > 0:
                print(f"[migration] {table}.{column}: 修复 {result.rowcount} 行时间数据 (+8h)")

        # 8. 修复 courses.fz_id：从完整 platform_course_id 改为最后两位（课序号）
        result = conn.execute(text(
            "UPDATE courses SET fz_id = SUBSTR(platform_course_id, -2) "
            "WHERE fz_id = platform_course_id AND platform_course_id IS NOT NULL"
        ))
        if result.rowcount > 0:
            print(f"[migration] courses.fz_id: 修复 {result.rowcount} 行（完整ID→课序号）")

        # 9. 重建 keypoints/summaries/mindmaps 表，为 user_id 添加 FK 约束和索引
        #    user_id 通过 _ADDED_COLUMNS 添加，SQLite ALTER TABLE ADD COLUMN 不带 FK
        _rebuild_tables_with_user_id_fk(conn)

    # 10. 将 storage/audios/ 中的 WAV 文件压缩为 FLAC（16bit），更新 audio_cache_path
    _migrate_wav_to_flac()


def _rebuild_tables_with_user_id_fk(conn) -> None:
    insp = inspect(engine)
    specs = {
        "keypoints": {
            "create": (
                "CREATE TABLE _keypoints_new ("
                "id INTEGER NOT NULL, "
                "task_id INTEGER NOT NULL, "
                "course_id INTEGER NOT NULL, "
                "lecture_id INTEGER, "
                "seq_index INTEGER NOT NULL, "
                "title VARCHAR(255) NOT NULL, "
                "category VARCHAR(24) NOT NULL, "
                "summary TEXT, "
                "timestamp_sec FLOAT NOT NULL, "
                "source_model VARCHAR(64), "
                "source_transcript_ids TEXT, "
                "generated_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, "
                "user_id VARCHAR(64), "
                "PRIMARY KEY (id), "
                "FOREIGN KEY(task_id) REFERENCES parse_tasks (id), "
                "FOREIGN KEY(course_id) REFERENCES courses (id), "
                "FOREIGN KEY(user_id) REFERENCES users (user_id))"
            ),
            "columns": (
                "id, task_id, course_id, lecture_id, seq_index, title, category, "
                "summary, timestamp_sec, source_model, source_transcript_ids, "
                "generated_at, user_id"
            ),
            "indexes": [
                "CREATE INDEX ix_keypoints_task_id ON keypoints (task_id)",
                "CREATE INDEX ix_keypoints_course_cat ON keypoints (course_id, category)",
                "CREATE INDEX ix_keypoints_course_ts ON keypoints (course_id, timestamp_sec)",
                "CREATE INDEX ix_keypoints_course_id ON keypoints (course_id)",
                "CREATE INDEX ix_keypoints_lecture_id ON keypoints (lecture_id)",
                "CREATE INDEX ix_keypoints_user_id ON keypoints (user_id)",
            ],
        },
        "summaries": {
            "create": (
                "CREATE TABLE _summaries_new ("
                "id INTEGER NOT NULL, "
                "task_id INTEGER NOT NULL, "
                "course_id INTEGER NOT NULL, "
                "lecture_id INTEGER, "
                "overview TEXT, "
                "chapter_points TEXT, "
                "key_details TEXT, "
                "review_hints TEXT, "
                "source_model VARCHAR(64), "
                "generated_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, "
                "user_id VARCHAR(64), "
                "PRIMARY KEY (id), "
                "FOREIGN KEY(task_id) REFERENCES parse_tasks (id), "
                "FOREIGN KEY(course_id) REFERENCES courses (id), "
                "FOREIGN KEY(user_id) REFERENCES users (user_id))"
            ),
            "columns": (
                "id, task_id, course_id, lecture_id, overview, chapter_points, "
                "key_details, review_hints, source_model, generated_at, user_id"
            ),
            "indexes": [
                "CREATE INDEX ix_summaries_task_id ON summaries (task_id)",
                "CREATE INDEX ix_summaries_lecture_id ON summaries (lecture_id)",
                "CREATE INDEX ix_summaries_course_id ON summaries (course_id)",
                "CREATE INDEX ix_summaries_user_id ON summaries (user_id)",
            ],
        },
        "mindmaps": {
            "create": (
                "CREATE TABLE _mindmaps_new ("
                "id INTEGER NOT NULL, "
                "task_id INTEGER NOT NULL, "
                "course_id INTEGER NOT NULL, "
                "lecture_id INTEGER, "
                "root_topic VARCHAR(255) NOT NULL, "
                "nodes TEXT NOT NULL, "
                "source_model VARCHAR(64), "
                "generated_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, "
                "user_id VARCHAR(64), "
                "PRIMARY KEY (id), "
                "FOREIGN KEY(task_id) REFERENCES parse_tasks (id), "
                "FOREIGN KEY(course_id) REFERENCES courses (id), "
                "FOREIGN KEY(user_id) REFERENCES users (user_id))"
            ),
            "columns": (
                "id, task_id, course_id, lecture_id, root_topic, nodes, "
                "source_model, generated_at, user_id"
            ),
            "indexes": [
                "CREATE INDEX ix_mindmaps_course_id ON mindmaps (course_id)",
                "CREATE INDEX ix_mindmaps_lecture_id ON mindmaps (lecture_id)",
                "CREATE INDEX ix_mindmaps_task_id ON mindmaps (task_id)",
                "CREATE INDEX ix_mindmaps_user_id ON mindmaps (user_id)",
            ],
        },
    }

    for table, spec in specs.items():
        fks = insp.get_foreign_keys(table)
        if any("user_id" in fk["constrained_columns"] for fk in fks):
            continue
        conn.execute(text(spec["create"]))
        conn.execute(text(
            f"INSERT INTO _{table}_new ({spec['columns']}) "
            f"SELECT {spec['columns']} FROM {table}"
        ))
        conn.execute(text(f"DROP TABLE {table}"))
        conn.execute(text(f"ALTER TABLE _{table}_new RENAME TO {table}"))
        for idx_sql in spec["indexes"]:
            conn.execute(text(idx_sql))
        print(f"[migration] {table}: 已添加 user_id FK 约束（重建表）")


def _migrate_wav_to_flac() -> None:
    audio_dir = Path("storage/audios")
    if not audio_dir.exists():
        return

    wav_files = sorted(audio_dir.glob("*.wav"))
    converted = 0
    for wav_path in wav_files:
        flac_path = wav_path.with_suffix(".flac")
        subprocess.run(
            ["ffmpeg", "-y", "-i", str(wav_path),
             "-sample_fmt", "s16", "-compression_level", "8",
             "-c", "flac", str(flac_path)],
            check=True, capture_output=True,
        )
        wav_path.unlink()
        converted += 1
    if converted:
        print(f"[migration] WAV→FLAC: 转换 {converted} 个文件")

    reencoded = 0
    for flac_path in sorted(audio_dir.glob("*.flac")):
        probe = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "stream=sample_fmt",
             "-of", "csv=p=0", str(flac_path)],
            capture_output=True, text=True,
        )
        if probe.stdout.strip() != "s32":
            continue
        tmp_path = flac_path.with_name(flac_path.stem + ".tmp.flac")
        subprocess.run(
            ["ffmpeg", "-y", "-i", str(flac_path),
             "-sample_fmt", "s16", "-compression_level", "8",
             "-c", "flac", str(tmp_path)],
            check=True, capture_output=True,
        )
        flac_path.unlink()
        tmp_path.rename(flac_path)
        reencoded += 1
    if reencoded:
        print(f"[migration] FLAC 24bit→16bit: 重新编码 {reencoded} 个文件")

    if converted or reencoded:
        with engine.begin() as conn:
            result = conn.execute(text(
                "UPDATE parse_tasks "
                "SET audio_cache_path = REPLACE(audio_cache_path, '.wav', '.flac') "
                "WHERE audio_cache_path LIKE '%.wav'"
            ))
            if result.rowcount > 0:
                print(f"[migration] 已更新 {result.rowcount} 条 audio_cache_path (.wav→.flac)")


if __name__ == "__main__":
    run()
    print("[migration] 迁移完成")