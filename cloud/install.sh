#!/usr/bin/env bash
# Installation de Salima Smile sur une VM Oracle Cloud (Ubuntu 22.04 / 24.04, ARM ou x86).
# Usage (sur la VM, dans le dossier ou l'archive a ete decompressee) :
#   sudo bash install.sh                    -> adresse gratuite <ip>.sslip.io
#   sudo bash install.sh salimasmile.com    -> votre propre nom de domaine
# Optionnel : placer cabinet.json a cote de ce script pour reprendre les donnees du cabinet.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Lancez avec sudo."; exit 1; }
SRC="$(cd "$(dirname "$0")/.." && pwd)"     # dossier contenant index.html
APP=/opt/salima
DATA=$APP/donnees
DOMAIN="${1:-}"

echo "== 1/7 Paquets systeme"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq curl ca-certificates gnupg debian-keyring debian-archive-keyring apt-transport-https iptables-persistent unattended-upgrades >/dev/null

echo "== 2/7 Node.js 22"
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
fi
node -v

echo "== 3/7 Caddy (HTTPS automatique)"
if ! command -v caddy >/dev/null; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -qq && apt-get install -y -qq caddy >/dev/null
fi

echo "== 4/7 Fichiers de l'application"
id salima >/dev/null 2>&1 || useradd --system --home $APP --shell /usr/sbin/nologin salima
mkdir -p $APP/cloud $APP/whatsapp-auto $DATA/sauvegardes
install -m 644 "$SRC/index.html" $APP/index.html
[ -f "$SRC/medicaments-dz.js" ] && install -m 644 "$SRC/medicaments-dz.js" $APP/medicaments-dz.js
install -m 644 "$SRC/cloud/serveur-cloud.mjs" $APP/cloud/serveur-cloud.mjs
install -m 644 "$SRC/whatsapp-auto/service.mjs" "$SRC/whatsapp-auto/package.json" $APP/whatsapp-auto/
[ -f "$SRC/whatsapp-auto/package-lock.json" ] && install -m 644 "$SRC/whatsapp-auto/package-lock.json" $APP/whatsapp-auto/
if [ -f "$SRC/cloud/cabinet.json" ] && [ ! -f $DATA/cabinet.json ]; then
  install -m 600 "$SRC/cloud/cabinet.json" $DATA/cabinet.json
  echo "   Donnees du cabinet importees."
fi
chown -R salima:salima $APP
chmod 750 $APP; chmod 700 $DATA
(cd $APP/whatsapp-auto && sudo -u salima HOME=$APP npm install --omit=dev --no-audit --no-fund --loglevel=error)

echo "== 5/7 Services (demarrage automatique)"
cat > /etc/systemd/system/salima.service <<EOF
[Unit]
Description=Salima Smile - application du cabinet
After=network-online.target
[Service]
User=salima
WorkingDirectory=$APP
Environment=APP_DIR=$APP DATA_DIR=$DATA PORT=3000 HOST=127.0.0.1 WA_URL=http://127.0.0.1:8081
ExecStart=/usr/bin/node $APP/cloud/serveur-cloud.mjs
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$DATA
PrivateTmp=true
[Install]
WantedBy=multi-user.target
EOF
cat > /etc/systemd/system/salima-wa.service <<EOF
[Unit]
Description=Salima Smile - service WhatsApp automatique
After=network-online.target
[Service]
User=salima
WorkingDirectory=$APP/whatsapp-auto
Environment=WA_HOST=127.0.0.1 WA_PORT=8081 TZ=Africa/Algiers
ExecStart=/usr/bin/node $APP/whatsapp-auto/service.mjs
Restart=always
RestartSec=10
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$APP/whatsapp-auto
PrivateTmp=true
[Install]
WantedBy=multi-user.target
EOF
timedatectl set-timezone Africa/Algiers || true
systemctl daemon-reload
systemctl enable --now salima salima-wa
systemctl restart salima salima-wa

echo "== 6/7 Pare-feu de la VM (ports 80 et 443)"
for P in 80 443; do
  if ! iptables -C INPUT -p tcp --dport $P -m state --state NEW -j ACCEPT 2>/dev/null; then
    N="$(iptables -L INPUT --line-numbers -n | awk '$2=="REJECT"{print $1; exit}')"
    if [ -n "$N" ]; then iptables -I INPUT "$N" -p tcp --dport $P -m state --state NEW -j ACCEPT
    else iptables -A INPUT -p tcp --dport $P -m state --state NEW -j ACCEPT; fi
  fi
done
netfilter-persistent save >/dev/null 2>&1 || true

echo "== 7/7 Adresse HTTPS"
if [ -z "$DOMAIN" ]; then
  IP="$(curl -fsS -4 https://ifconfig.me || true)"
  [ -n "$IP" ] || { echo "IP publique introuvable : relancez avec votre domaine."; exit 1; }
  DOMAIN="${IP//./-}.sslip.io"
fi
cat > /etc/caddy/Caddyfile <<EOF
$DOMAIN {
	encode gzip
	header Strict-Transport-Security "max-age=31536000"
	reverse_proxy 127.0.0.1:3000
}
EOF
systemctl reload caddy || systemctl restart caddy
sleep 2
echo
echo "============================================================="
echo "  Salima Smile est en ligne :  https://$DOMAIN"
echo "============================================================="
if [ -f $DATA/CODE-INSTALLATION.txt ]; then
  echo "  Premiere utilisation : code d'installation = $(cat $DATA/CODE-INSTALLATION.txt)"
fi
echo "  (Le certificat HTTPS peut prendre 1 minute la premiere fois.)"
echo "  Si la page ne s'ouvre pas : console Oracle > Reseau > Liste de securite,"
echo "  ajoutez les regles entrantes TCP 80 et 443 depuis 0.0.0.0/0."
