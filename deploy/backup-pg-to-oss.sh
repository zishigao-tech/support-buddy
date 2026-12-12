#!/usr/bin/env bash
# 每日自动将 PostgreSQL 数据库压缩备份到阿里云 OSS（supportbuddy-media-bj/backups/）
# 用法：
#   立即执行一次：bash /opt/supportbuddy/deploy/backup-pg-to-oss.sh
#   安装每天凌晨 3 点定时任务：bash /opt/supportbuddy/deploy/backup-pg-to-oss.sh --install-cron

set -euo pipefail

DEPLOY_DIR="$(cd "$(dirname "$0")" && pwd)"

if [ "${1:-}" = "--install-cron" ]; then
  CRON_LINE="0 3 * * * /usr/bin/env bash ${DEPLOY_DIR}/backup-pg-to-oss.sh >> /var/log/supportbuddy-backup.log 2>&1"
  (crontab -l 2>/dev/null | grep -v "backup-pg-to-oss.sh" || true; echo "$CRON_LINE") | crontab -
  echo "已安装每日 03:00 定时备份任务："
  crontab -l | grep "backup-pg-to-oss.sh"
  exit 0
fi

cd "$DEPLOY_DIR"
docker compose exec -T postgres pg_dump -U supportbuddy -Fc supportbuddy \
  | gzip -9 \
  | docker compose exec -T api node dist/backup.js
