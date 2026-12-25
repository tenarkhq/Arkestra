#!/usr/bin/env bash
# Packs what cannot be made again: the rooms and their files, the editor's settings, the login record and the
# install's settings. One archive a day, the last 14 kept, readable by root only (the login record is in it).
#   Restore: stop the three services, unpack over / (tar -xzpf <archive> -C /), start them.
set -euo pipefail
umask 077
DEST="${ARKESTRA_BACKUP_DIR:-/var/backups/arkestra}"
KEEP="${ARKESTRA_BACKUP_KEEP:-14}"
HOME_DIR="$( getent passwd arkestra | cut -d: -f6 )"
mkdir -p "${DEST}"
ROOTS=()
for p in "${HOME_DIR}/.arkestra-server/data/User" "${HOME_DIR}/.config/arkestra" /etc/arkestra; do
  if [[ -e "${p}" ]]; then ROOTS+=("${p#/}"); fi
done
FILE="${DEST}/arkestra-$( date +%F ).tar.gz"
# tar says 1 when a file changed while it was read; every room file is replaced whole, so the archive is good.
tar -czpf "${FILE}.tmp" -C / "${ROOTS[@]}" || [[ $? == 1 ]]
tar -tzf "${FILE}.tmp" > /dev/null
mv "${FILE}.tmp" "${FILE}"
ls -1 "${DEST}"/arkestra-*.tar.gz | sort -r | tail -n "+$(( KEEP + 1 ))" | xargs -r rm -f --
echo "${FILE} ($( du -h "${FILE}" | cut -f1 ))"
