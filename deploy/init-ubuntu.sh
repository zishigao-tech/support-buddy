#!/usr/bin/env bash
# Ubuntu 24.04 (2 vCPU / 2 GiB RAM) 首次初始化脚本：
# 1) 创建 2 GiB Swap 防 OOM
# 2) 安装 Docker Engine + Compose 插件（走阿里云镜像加速）
# 3) 配置 Docker 日志轮转防撑爆 40 GiB 系统盘
# 用法：以 root 在服务器上执行 `bash init-ubuntu.sh`

set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "请使用 root 权限运行本脚本。" >&2
  exit 1
fi

echo "==> 1. 配置 2 GiB Swap..."
if ! swapon --show | grep -q '/swapfile'; then
  if [ ! -f /swapfile ]; then
    fallocate -l 2G /swapfile
    chmod 600 /swapfile
    mkswap /swapfile
  fi
  swapon /swapfile
  if ! grep -q '^/swapfile ' /etc/fstab; then
    echo '/swapfile none swap sw 0 0' >> /etc/fstab
  fi
fi
sysctl -w vm.swappiness=20 >/dev/null
if ! grep -q '^vm.swappiness=' /etc/sysctl.conf; then
  echo 'vm.swappiness=20' >> /etc/sysctl.conf
fi

echo "==> 2. 安装 Docker + Compose..."
if ! command -v docker >/dev/null 2>&1; then
  apt-get update
  apt-get install -y ca-certificates curl gnupg
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://mirrors.aliyun.com/docker-ce/linux/ubuntu/gpg | gpg --dearmor -o /etc/apt/keyrings/docker.gpg
  chmod a+r /etc/apt/keyrings/docker.gpg
  echo \
    "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://mirrors.aliyun.com/docker-ce/linux/ubuntu \
    $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-compose-plugin
fi

echo "==> 3. 配置 Docker 日志轮转..."
mkdir -p /etc/docker
if [ ! -f /etc/docker/daemon.json ]; then
  cat >/etc/docker/daemon.json <<'EOF'
{
  "log-driver": "json-file",
  "log-opts": {
    "max-size": "10m",
    "max-file": "3"
  }
}
EOF
  systemctl restart docker
fi

mkdir -p /opt/supportbuddy/deploy/web-dist

echo "==> 初始化完成："
free -h
docker --version
docker compose version
