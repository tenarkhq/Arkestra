#!/usr/bin/env bash
# Builds the browser edition (VS Code's own web server with the Arkestra identity and
# extensions) for Linux x64, in an Ubuntu 22.04 container, so the host needs only podman
# or docker. Usage: scripts/build-server.sh
# Result: build/work/vscode-reh-web-linux-x64/bin/arkestra-server
set -eo pipefail

if [[ "$1" != "--inside" ]]; then
  ROOT="$( cd "$( dirname "${BASH_SOURCE[0]}" )/.." && pwd )"
  ENGINE="$( command -v podman || command -v docker )"
  exec "${ENGINE}" run --rm -v "${ROOT}:/src" docker.io/library/ubuntu:22.04 bash /src/scripts/build-server.sh --inside
fi

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq git jq curl xz-utils python3 build-essential pkg-config ca-certificates \
  libkrb5-dev libx11-dev libxkbfile-dev libsecret-1-dev > /dev/null
NODE="$( cat /src/vendor/vscodium/.nvmrc )"
mkdir -p /opt/node
curl -fsSL "https://nodejs.org/dist/v${NODE}/node-v${NODE}-linux-x64.tar.xz" | tar -xJ --strip-components=1 -C /opt/node
export PATH="/opt/node/bin:${PATH}"

export OS_NAME=linux VSCODE_ARCH=x64
export SHOULD_BUILD=yes SHOULD_BUILD_CLI=no SHOULD_BUILD_REH=no SHOULD_BUILD_REH_WEB=yes
CI_BUILD=no ARKESTRA_SKIP_PREPARE=yes bash /src/scripts/prepare.sh /src/build/work

cd /src/build/work
. /src/branding/arkestra.env
MS_TAG="$( jq -r '.tag' upstream/stable.json )"
MS_COMMIT="$( jq -r '.commit' upstream/stable.json )"
RELEASE_VERSION="${MS_TAG}$( printf "%04d" $(( $(date +%-j) * 24 + $(date +%-H) )) )"
export MS_TAG MS_COMMIT RELEASE_VERSION
# Anything but "no" leaves out the desktop packing in VSCodium's build.sh.
CI_BUILD=yes bash ./build.sh

# The room engine (docs/engine.md): one Node file beside the server, built from the extensions' own sources.
mkdir -p vscode-reh-web-linux-x64/arkestra-engine
vscode/build/node_modules/.bin/esbuild /src/engine/src/main.ts --bundle --platform=node --format=esm --target=node22 \
  --tsconfig-raw='{}' --log-level=error --outfile=vscode-reh-web-linux-x64/arkestra-engine/arkestra-engine.mjs
