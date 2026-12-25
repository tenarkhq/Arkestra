#!/usr/bin/env bash
# Installs or updates the Arkestra server (the browser edition) on one Linux x64 machine with systemd.
# Run as root from a checkout of this repo:
#
#   sudo scripts/install-server.sh --domain arkestra.example.com [--caddy] [--with-clis] [--lang hu]
#   sudo scripts/install-server.sh --update            # later: new build, same settings
#
# What it does:
#   - builds the server if build/work/vscode-reh-web-linux-x64 is missing (scripts/build-server.sh, podman or docker)
#     or takes a built tree from --source <dir>
#   - creates the service account `arkestra` (no sudo; it runs the editor, the room engine, the login gate and the
#     agents' CLIs), installs /opt/arkestra/{editor,gate}, /etc/arkestra/arkestra.env and the three systemd units
#   - on first install asks for the login name and password and prints the TOTP secret and recovery codes once
#   - with --caddy adds the HTTPS site to /etc/caddy/Caddyfile (Caddy gets the certificate by itself); otherwise
#     point your own TLS proxy at 127.0.0.1:<port> (README, "Running it on a server")
#   - with --with-clis installs the Claude Code and Codex CLIs for the account (sign in once afterwards)
# An update waits until no room has a turn running, keeps the previous build in /opt/arkestra/editor.old and
# restarts the services. Nothing here depends on a particular machine, account or domain.
set -euo pipefail

ROOT="$( cd "$( dirname "${BASH_SOURCE[0]}" )/.." && pwd )"
DOMAIN="" SOURCE="" PORT="7850" LANG_CODE="en" CADDY=0 CLIS=0 UPDATE=0 LOGIN_USER=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --domain) DOMAIN="$2"; shift 2 ;;
    --source) SOURCE="$2"; shift 2 ;;
    --port) PORT="$2"; shift 2 ;;
    --lang) LANG_CODE="$2"; shift 2 ;;
    --user) LOGIN_USER="$2"; shift 2 ;;
    --caddy) CADDY=1; shift ;;
    --with-clis) CLIS=1; shift ;;
    --update) UPDATE=1; shift ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    *) echo "Unknown option: $1 (see --help)" >&2; exit 2 ;;
  esac
done

die() { echo "install-server: $*" >&2; exit 1; }
[[ "$(id -u)" == 0 ]] || die "run it as root (sudo)"
[[ "$(uname -s)-$(uname -m)" == "Linux-x86_64" ]] || die "only Linux x64 is supported"
command -v systemctl > /dev/null || die "systemd is required"

ACCOUNT=arkestra
HOME_DIR=/home/${ACCOUNT}
OPT=/opt/arkestra
ENV_FILE=/etc/arkestra/arkestra.env
AUTH_FILE=${HOME_DIR}/.config/arkestra/auth.json

if [[ ${UPDATE} == 1 ]]; then
  [[ -f ${ENV_FILE} ]] || die "no installation to update (${ENV_FILE} is missing)"
else
  [[ -n "${DOMAIN}" ]] || die "--domain is required on the first install"
  [[ "${DOMAIN}" =~ ^[A-Za-z0-9.-]+$ ]] || die "--domain takes a host name, e.g. arkestra.example.com"
  [[ "${PORT}" =~ ^[0-9]+$ ]] || die "--port takes a number"
fi

# 1. The build.
if [[ -z "${SOURCE}" ]]; then
  SOURCE="${ROOT}/build/work/vscode-reh-web-linux-x64"
  if [[ ! -x "${SOURCE}/bin/arkestra-server" ]]; then
    echo "Building the server (about 20 minutes)..."
    "${ROOT}/scripts/build-server.sh"
  fi
fi
[[ -x "${SOURCE}/bin/arkestra-server" && -f "${SOURCE}/arkestra-engine/arkestra-engine.mjs" ]] \
  || die "${SOURCE} is not a server build (bin/arkestra-server or arkestra-engine/ missing)"

# 2. The account.
if ! id -u ${ACCOUNT} > /dev/null 2>&1; then
  useradd --system --create-home --home-dir ${HOME_DIR} --shell /bin/bash ${ACCOUNT}
  chmod 700 ${HOME_DIR}
fi

# 3. An update waits for the running turns: restarting the engine would cut them.
if [[ ${UPDATE} == 1 && -S /run/arkestra/engine.sock ]]; then
  running() {
    runuser -u ${ACCOUNT} -- ${OPT}/editor/node -e '
      const s = require("net").connect("/run/arkestra/engine.sock");
      let buf = ""; s.on("error", () => { console.log(0); process.exit(0); });
      s.on("connect", () => s.write(JSON.stringify({ id: 1, method: "rooms.running" }) + "\n"));
      s.on("data", d => { buf += d; for (const line of buf.split("\n").slice(0, -1)) {
        const m = JSON.parse(line); if (m.id === 1) { console.log((m.result ?? []).length); process.exit(0); } } });
      setTimeout(() => { console.log(0); process.exit(0); }, 5000);' 2> /dev/null || echo 0
  }
  while [[ "$(running)" != 0 ]]; do echo "A turn is running in a room; waiting for it to finish..."; sleep 30; done
fi

# 4. Program files.
install -d -m 755 ${OPT}
rm -rf ${OPT}/editor.new
cp -a "${SOURCE}" ${OPT}/editor.new
chown -R root:root ${OPT}/editor.new
install -d -m 755 ${OPT}/gate.new
cp -a "${ROOT}/server/gate.mjs" "${ROOT}/server/auth.mjs" "${ROOT}/server/auth-store.mjs" \
  "${ROOT}/server/auth-setup.mjs" "${ROOT}/server/push.mjs" "${ROOT}/server/login" "${ROOT}/server/m" ${OPT}/gate.new/
mkdir -p ${OPT}/gate.new/m/fonts
cp "${ROOT}"/extensions/arkestra-rooms/media/fonts/* ${OPT}/gate.new/m/fonts/
chown -R root:root ${OPT}/gate.new

# 5. Settings (kept on update).
install -d -m 755 /etc/arkestra
if [[ ! -f ${ENV_FILE} ]]; then
  printf 'ARKESTRA_ORIGIN=https://%s\nARKESTRA_PORT=%s\nARKESTRA_LANG=%s\n' "${DOMAIN}" "${PORT}" "${LANG_CODE}" > ${ENV_FILE}
  chmod 644 ${ENV_FILE}
fi

# 6. Swap in the new files and restart.
systemctl stop arkestra.service arkestra-editor.service arkestra-engine.service 2> /dev/null || true
if [[ -d ${OPT}/editor ]]; then rm -rf ${OPT}/editor.old; mv ${OPT}/editor ${OPT}/editor.old; fi
mv ${OPT}/editor.new ${OPT}/editor
# What the server remembers of the previous build's own extensions (their manifests); it reads them again.
rm -rf ${HOME_DIR}/.arkestra-server/data/CachedProfilesData
rm -rf ${OPT}/gate; mv ${OPT}/gate.new ${OPT}/gate
install -m 644 "${ROOT}"/server/systemd/arkestra-engine.service "${ROOT}"/server/systemd/arkestra-editor.service \
  "${ROOT}"/server/systemd/arkestra.service /etc/systemd/system/
install -m 755 "${ROOT}/server/backup.sh" ${OPT}/backup.sh
install -m 644 "${ROOT}"/server/systemd/arkestra-backup.service "${ROOT}"/server/systemd/arkestra-backup.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now arkestra-engine.service arkestra-editor.service arkestra.service arkestra-backup.timer > /dev/null

# 7. The login, once.
if [[ ! -f ${AUTH_FILE} ]]; then
  if [[ -z "${LOGIN_USER}" ]]; then read -r -p "Login name: " LOGIN_USER; fi
  read -r -s -p "Password (at least 12 characters): " PASS; echo
  [[ ${#PASS} -ge 12 ]] || die "the password is shorter than 12 characters; run the installer again"
  printf '%s\n' "${PASS}" | runuser -u ${ACCOUNT} -- env HOME=${HOME_DIR} ${OPT}/editor/node ${OPT}/gate/auth-setup.mjs --user "${LOGIN_USER}"
  unset PASS
fi

# 8. HTTPS through Caddy, if asked.
if [[ ${CADDY} == 1 ]]; then
  command -v caddy > /dev/null || die "--caddy: Caddy is not installed (https://caddyserver.com/docs/install)"
  ORIGIN_HOST="$( sed -n 's#^ARKESTRA_ORIGIN=https\?://##p' ${ENV_FILE} )"
  GATE_PORT="$( sed -n 's/^ARKESTRA_PORT=//p' ${ENV_FILE} )"
  if ! grep -q "^${ORIGIN_HOST} {" /etc/caddy/Caddyfile 2> /dev/null; then
    printf '\n%s {\n\treverse_proxy 127.0.0.1:%s\n}\n' "${ORIGIN_HOST}" "${GATE_PORT}" >> /etc/caddy/Caddyfile
    systemctl enable caddy > /dev/null 2>&1 || true
    systemctl reload-or-restart caddy
  fi
fi

# 9. The agents' CLIs, if asked. They run as the account, so they are installed into its home.
if [[ ${CLIS} == 1 ]]; then
  runuser -l ${ACCOUNT} -c 'curl -fsSL https://claude.ai/install.sh | bash' || echo "Claude Code CLI: install failed"
  if command -v npm > /dev/null; then
    runuser -l ${ACCOUNT} -c 'npm install -g --prefix ~/.local @openai/codex' || echo "Codex CLI: install failed"
  else
    echo "Codex CLI skipped: it needs Node.js with npm on the machine."
  fi
  echo "Sign in once:  sudo -u ${ACCOUNT} -i claude   and   sudo -u ${ACCOUNT} -i codex login"
fi

for unit in arkestra-engine arkestra-editor arkestra; do
  systemctl is-active --quiet ${unit} || die "${unit}.service did not start (journalctl -u ${unit})"
done
echo "Arkestra is running: $( sed -n 's/^ARKESTRA_ORIGIN=//p' ${ENV_FILE} )"
