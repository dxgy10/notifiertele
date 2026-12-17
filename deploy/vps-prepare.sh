# dijalankan di VPS oleh setup-vps.sh
set -e
export DEBIAN_FRONTEND=noninteractive
sudo apt-get update -qq
sudo apt-get install -y -qq git curl ca-certificates >/dev/null
if ! command -v node >/dev/null || [ "$(node -v | cut -c2- | cut -d. -f1)" -lt 20 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - >/dev/null
  sudo apt-get install -y -qq nodejs >/dev/null
fi
echo "   node $(node -v), git $(git --version | cut -d' ' -f3)"
mkdir -p ~/.ssh && chmod 700 ~/.ssh
[ -f ~/.ssh/lpbot_deploy ] || ssh-keygen -q -t ed25519 -N "" -C "lpbot-vps" -f ~/.ssh/lpbot_deploy
