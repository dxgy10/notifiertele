# dijalankan di VPS oleh setup-vps.sh
set -e
U="$(whoami)"; D="$HOME/lpbot"
export GIT_SSH_COMMAND="ssh -i $HOME/.ssh/lpbot_deploy -o StrictHostKeyChecking=accept-new"
[ -d "$D/.git" ] || git clone -q "${REPO:-git@github.com:YOUR_GITHUB/lpbot.git}" "$D"
cd "$D"
git config core.sshCommand "ssh -i $HOME/.ssh/lpbot_deploy -o StrictHostKeyChecking=accept-new"
npm ci --omit=dev --no-audit --no-fund --loglevel=error
mkdir -p data
sudo tee /etc/systemd/system/lpbot.service >/dev/null <<UNIT
[Unit]
Description=LP notifier bots
After=network-online.target
Wants=network-online.target
[Service]
User=$U
WorkingDirectory=$D
ExecStart=/usr/bin/env node src/index.js
Restart=always
RestartSec=5
Environment=NODE_ENV=production
[Install]
WantedBy=multi-user.target
UNIT
sudo tee /etc/systemd/system/lpbot-update.service >/dev/null <<UNIT
[Unit]
Description=Pull lpbot updates from GitHub
[Service]
Type=oneshot
ExecStart=/bin/bash $D/deploy/update.sh $U
UNIT
sudo tee /etc/systemd/system/lpbot-update.timer >/dev/null <<UNIT
[Unit]
Description=Check lpbot updates every minute
[Timer]
OnBootSec=1min
OnUnitActiveSec=1min
[Install]
WantedBy=timers.target
UNIT
sudo systemctl daemon-reload
echo "   bot terpasang di $D"
