#!/usr/bin/env bash
# One-click bootstrap for Ubuntu 22.04 2C 2GiB Aliyun ECS (Beijing)
set -euo pipefail

echo "==> [1/4] Configuring 2GB Swap (OOM safety net for 2GiB RAM)..."
if ! swapon --show | grep -q '/swapfile'; then
  fallocate -l 2G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
  sysctl vm.swappiness=20
  echo 'vm.swappiness=20' >> /etc/sysctl.conf
fi

echo "==> [2/4] Installing Docker Engine & Compose Plugin..."
if ! command -v docker >/dev/null 2>&1; then
  apt-get update -y
  apt-get install -y ca-certificates curl gnupg
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL http://mirrors.cloud.aliyuncs.com/docker-ce/linux/ubuntu/gpg | gpg --dearmor --yes -o /etc/apt/keyrings/docker.gpg
  chmod a+r /etc/apt/keyrings/docker.gpg
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] http://mirrors.cloud.aliyuncs.com/docker-ce/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update -y
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-compose-plugin
fi

echo "==> [3/4] Configuring Docker log rotation..."
mkdir -p /etc/docker
cat <<'EOF' > /etc/docker/daemon.json
{
  "log-driver": "json-file",
  "log-opts": {
    "max-size": "20m",
    "max-file": "3"
  }
}
EOF
systemctl enable docker
systemctl restart docker

echo "==> [4/4] Creating deployment directory /opt/novel-studio..."
mkdir -p /opt/novel-studio/deploy/certs

echo "Done! Next steps:"
echo "  1. Copy docker-compose.prod.yml, deploy/nginx.conf, and .env.prod into /opt/novel-studio"
echo "  2. Run: cd /opt/novel-studio && docker compose -f docker-compose.prod.yml up -d"
