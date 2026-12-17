# auto-update (root, tiap menit): tarik perubahan dari GitHub, restart bot kalau ada yang baru
U="${1:-ubuntu}"; D="/home/$U/lpbot"
as() { runuser -u "$U" -- "$@"; }
cd "$D" || exit 0
as git fetch -q origin main || exit 0
[ "$(as git rev-parse HEAD)" = "$(as git rev-parse origin/main)" ] && exit 0
LOCK_OLD="$(sha1sum package-lock.json)"
as git reset -q --hard origin/main
[ "$LOCK_OLD" != "$(sha1sum package-lock.json)" ] && as npm ci --omit=dev --no-audit --no-fund --loglevel=error
systemctl restart lpbot.service
echo "$(date '+%F %T') update -> $(as git rev-parse --short HEAD)" >> "$D/data/update.log"
