#!/bin/bash
# Jalankan di Mac:  bash ~/Claude/lpbot/deploy/setup-vps.sh
# Memindahkan bot dari laptop ke VPS (sekali saja).
set -e
HOST="${1:?usage: setup-vps.sh user@your-vps}"
cd "$(dirname "$0")/.."

echo; echo "== 1/5 Pasang kunci SSH di VPS =="
echo "   Kalau ditanya 'yes/no' ketik: yes   ·   kalau diminta password: pakai password VPS dari email OVH"
ssh-copy-id -i ~/.ssh/id_ed25519.pub -o StrictHostKeyChecking=accept-new "$HOST"

echo; echo "== 2/5 Install Node.js & git di VPS (1-3 menit) =="
ssh "$HOST" 'bash -s' < deploy/vps-prepare.sh

echo; echo "== 3/5 Kunci akses repo GitHub =="
ssh "$HOST" 'cat ~/.ssh/lpbot_deploy.pub' > deploy/vps_deploy_key.pub
cat deploy/vps_deploy_key.pub
echo ">>> Bilang ke Claude: 'sudah langkah 3'. Menunggu akses repo dibuka..."
until ssh "$HOST" 'GIT_SSH_COMMAND="ssh -i ~/.ssh/lpbot_deploy -o StrictHostKeyChecking=accept-new" git ls-remote "${REPO:-git@github.com:YOUR_GITHUB/lpbot.git}" >/dev/null 2>&1'; do sleep 10; done
echo "   Akses repo OK"

echo; echo "== 4/5 Pasang bot di VPS & pindahkan data =="
ssh "$HOST" 'bash -s' < deploy/vps-install.sh
echo "   Mematikan bot di laptop supaya tidak dobel..."
pkill -f "src/index.js" 2>/dev/null || true
sleep 3
scp -q .env "$HOST":lpbot/.env
scp -q -r data/. "$HOST":lpbot/data/

echo; echo "== 5/5 Menyalakan bot di VPS =="
ssh "$HOST" 'sudo systemctl enable --now lpbot.service lpbot-update.timer >/dev/null 2>&1; sleep 20; tail -n 8 ~/lpbot/data/bot.log'
echo; echo "SELESAI. Bot sekarang jalan 24 jam di VPS. Terminal & laptop boleh ditutup."
