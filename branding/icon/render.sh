#!/usr/bin/env bash
# Renders the SVG sources from gen.mjs to the PNGs pack.py reads. The large ones are
# 4096 px, so every packed size is a high-quality reduction (no aliased crystal facets).
# Needs rsvg-convert (librsvg2-bin).
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p out
rsvg-convert -w 4096 k.svg -o out/k-4096.png
rsvg-convert -w 4096 full.svg -o out/full-4096.png
rsvg-convert -w 4096 maskable.svg -o out/maskable-4096.png
rsvg-convert -w 1024 small.svg -o out/small-1024.png
echo ok
