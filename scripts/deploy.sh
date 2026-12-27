#!/usr/bin/env bash
# ============================================================
# 交大课录智析 · 服务器端部署脚本
# 由 GitHub Actions self-hosted runner 调用
#
# 流程：备份 SQLite → 构建镜像 → 启动容器 → 健康检查 → 失败回滚 DB
#
# 前置：服务器 WSL2 已装 Docker Engine，.env 已放在项目根目录
# ============================================================
set -euo pipefail

# ---- 配置 ----
WORK_DIR="$(cd "$(dirname "$0")/.." && pwd)"
COMPOSE_FILE="docker-compose.yml"
HEALTH_URL="http://localhost:8000/api/v1/health"
HEALTH_TIMEOUT=180          # 后端含 Playwright Chromium 启动较慢
DB_PATH="backend/storage/db/app.db"
BACKUP_DIR="backend/storage/db/backups"
KEEP_BACKUPS=10             # 只保留最近 N 个备份

cd "$WORK_DIR"

# 拉取最新代码
echo "  → 拉取最新代码..."
git pull origin main --ff-only

# ---- 同步 .env.example → .env（保留敏感值）----
echo ""
echo "[0/6] 同步 .env 配置..."
ENV_FILE=".env"
ENV_EXAMPLE=".env.example"
if [ -f "$ENV_FILE" ]; then
  # 提取需要保留的敏感值
  PRESERVED_KEYS="SECRET_KEY SILICONFLOW_API_KEY SILICONFLOW_API_KEYS OSS_ACCESS_KEY_ID OSS_ACCESS_KEY_SECRET"
  TEMP_PRESERVE=$(mktemp)
  for key in $PRESERVED_KEYS; do
    old_val=$(grep -E "^${key}=" "$ENV_FILE" 2>/dev/null | head -1 | cut -d'=' -f2-)
    if [ -n "$old_val" ]; then
      echo "${key}=${old_val}" >> "$TEMP_PRESERVE"
    fi
  done
  # 用新模板覆盖，再写回保留值
  cp "$ENV_EXAMPLE" "$ENV_FILE"
  while IFS='=' read -r key val; do
    [ -z "$key" ] && continue
    # 替换 .env 中对应行（保留敏感值，覆盖模板占位符）
    if grep -q "^${key}=" "$ENV_FILE"; then
      sed -i "s|^${key}=.*|${key}=${val}|" "$ENV_FILE"
    else
      echo "${key}=${val}" >> "$ENV_FILE"
    fi
  done < "$TEMP_PRESERVE"
  rm -f "$TEMP_PRESERVE"
  echo "  ✓ .env 已从模板更新，敏感值已保留"
else
  cp "$ENV_EXAMPLE" "$ENV_FILE"
  echo "  ✓ .env 不存在，已从模板创建（请填写 API Key 等敏感值）"
fi

echo "============================================================"
echo "  交大课录智析 · 部署开始  $(date '+%Y-%m-%d %H:%M:%S')"
echo "  工作目录: $WORK_DIR"
echo "  Git: $(git rev-parse --short HEAD) $(git log -1 --format='%s')"
echo "============================================================"

# ---- 1. 备份 SQLite ----
echo ""
echo "[1/5] 备份 SQLite 数据库..."
if [ -f "$DB_PATH" ]; then
  mkdir -p "$BACKUP_DIR"
  BACKUP="$BACKUP_DIR/app.db.$(date '+%Y%m%d_%H%M%S').bak"
  # 用 sqlite3 .backup 更安全（WAL 一致性快照）；没有 sqlite3 则直接 cp
  if command -v sqlite3 > /dev/null 2>&1; then
    sqlite3 "$DB_PATH" ".backup '$BACKUP'"
  else
    cp "$DB_PATH" "$BACKUP"
  fi
  echo "  ✓ 已备份到 $BACKUP ($(du -h "$BACKUP" | cut -f1))"
  # 清理旧备份
  ls -t "$BACKUP_DIR"/app.db.*.bak 2>/dev/null | tail -n +$((KEEP_BACKUPS + 1)) | xargs -r rm --
else
  echo "  - 数据库不存在（首次部署），跳过备份"
fi

# ---- 1.5 清理3天前音频缓存 ----
echo ""
echo "[1.5/6] 清理3天前音频缓存..."
AUDIO_DIR="backend/storage/audios"
if [ -d "$AUDIO_DIR" ]; then
  REMOVED=$(find "$AUDIO_DIR" -type f -not -name ".gitkeep" -mtime +2 -print -delete 2>/dev/null | wc -l)
  echo "  ✓ 已清理 $REMOVED 个过期音频文件"
else
  echo "  - 音频目录不存在，跳过"
fi

# ---- 2. 记录当前容器状态（用于回滚诊断）----
echo ""
echo "[2/5] 记录当前容器状态..."
OLD_BACKEND_ID=$(docker compose -f "$COMPOSE_FILE" ps -q backend 2>/dev/null || echo "")
if [ -n "$OLD_BACKEND_ID" ]; then
  echo "  ✓ 当前 backend 容器: ${OLD_BACKEND_ID:0:12}"
else
  echo "  - 无运行中的容器（首次部署）"
fi

# ---- 3. 构建镜像 ----
echo ""
echo "[3/5] 构建镜像（Docker BuildKit 层缓存中）..."
docker compose -f "$COMPOSE_FILE" build --progress=plain 2>&1 | tail -5
echo "  ✓ 镜像构建完成"

# ---- 4. 启动新容器 ----
echo ""
echo "[4/6] 启动容器..."
docker compose -f "$COMPOSE_FILE" up -d --remove-orphans
echo "  ✓ 容器已启动"

# ---- 5. 数据库迁移（如果迁移脚本非空）----
MIGRATION_SCRIPT="backend/scripts/db_migration.py"
echo ""
echo "[5/6] 检查数据库迁移脚本..."
if [ -f "$MIGRATION_SCRIPT" ] && [ -s "$MIGRATION_SCRIPT" ]; then
  echo "  → 发现迁移脚本，执行中..."
  docker compose -f "$COMPOSE_FILE" exec -T backend uv run python scripts/db_migration.py
  if [ $? -eq 0 ]; then
    echo "  ✓ 迁移完成，重置脚本为模板"
    printf '%s\n%s\n%s\n%s\n%s\n%s\n%s' \
      '"""数据库迁移脚本：由 deploy.sh 在部署时自动检测并执行。' \
      '' \
      '每次需要数据库迁移时，将迁移逻辑写入此文件，部署后自动清空。' \
      '脚本在容器内执行，可使用 SQLAlchemy 和项目配置。' \
      '' \
      '当前迁移内容：' \
      '"""' > "$MIGRATION_SCRIPT"
  else
    echo "  ❌ 迁移失败！请检查迁移脚本"
    exit 1
  fi
else
  echo "  - 无迁移脚本（或已清空），跳过"
fi

# ---- 6. 等待健康检查 ----
echo ""
echo "[6/6] 等待健康检查（最长 ${HEALTH_TIMEOUT}s）..."
DEADLINE=$(( $(date '+%s') + HEALTH_TIMEOUT ))
HEALTHY=false
while [ "$(date '+%s')" -lt "$DEADLINE" ]; do
  if curl -sf "$HEALTH_URL" > /dev/null 2>&1; then
    HEALTHY=true
    break
  fi
  sleep 3
  printf "."
done
echo ""

if [ "$HEALTHY" = true ]; then
  echo ""
  echo "============================================================"
  echo "  ✅ 部署成功！服务健康"
  echo "  后端 API: http://localhost:8000/api/v1   (文档 /docs)"
  echo "  前端页面: http://localhost:3000"
  echo "  数据库管理: http://localhost:8080"
  echo "============================================================"

  # 启动 sqlite-web（后台，端口 8080）
  export PATH="$HOME/.local/bin:$PATH"
  if command -v sqlite_web > /dev/null 2>&1; then
    nohup sqlite_web "$DB_PATH" --host 0.0.0.0 --port 8080 --no-browser > /dev/null 2>&1 &
    echo "  ✓ sqlite-web 已启动 (http://localhost:8080)"
  else
    echo "  ! sqlite-web 未安装，跳过（pipx install sqlite-web 可启用）"
  fi

  # ---- Docker 清理（释放磁盘，保留运行中的容器和卷）----
  echo ""
  echo "[cleanup] Docker 资源清理..."
  # 悬空镜像（<none> 标签的中间层）
  docker image prune -f 2>/dev/null | tail -1 || true
  # 未使用的卷（dangling，无容器引用）
  docker volume prune -f 2>/dev/null | tail -1 || true
  # 悬空网络
  docker network prune -f 2>/dev/null | tail -1 || true
  # 构建缓存（保留最近一次，清理更早的缓存层）
  docker builder prune -f --keep-storage=1g 2>/dev/null | tail -1 || true
  echo "  ✓ Docker 清理完成"
  echo "  磁盘可用: $(df -h / | tail -1 | awk '{print $4}')"
  exit 0
else
  echo ""
  echo "============================================================"
  echo "  ❌ 健康检查超时！部署失败"
  echo "============================================================"
  # 打印最近日志辅助诊断
  echo "--- backend 最近日志 ---"
  docker compose -f "$COMPOSE_FILE" logs --tail=30 backend 2>/dev/null || true
  echo ""
  echo "诊断建议:"
  echo "  1. 查看完整日志: docker compose -f $COMPOSE_FILE logs"
  echo "  2. 回滚代码:     git revert HEAD && bash scripts/deploy.sh"
  echo "  3. 恢复数据库:   cp $BACKUP_DIR/app.db.*.bak $DB_PATH"
  exit 1
fi