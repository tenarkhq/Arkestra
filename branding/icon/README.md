# Arkestra app icon

The mark is the Tenark Csúcs arch (stone gradient, white edge light, pink glow) holding a
325-facet trillion-cut violet crystal: the 2ARK Ikercsúcs and the earlier Arkestra Kristály
made one. Direction B, approved by the owner on 2026-12-11.

`gen.mjs` draws the sources: `full.svg` (full-bleed, web and phone), `maskable.svg` (the mark
inside the Android safe zone), `small.svg` (the simplified mark for 48 px and below, also the
SVG favicon) and `k.svg` (the desktop plate: rounded square with the macOS margin).

To rebuild the icons:

1. `node gen.mjs`
2. `./render.sh` (needs `rsvg-convert`): writes `out/`, the large sources at 4096 px, so every
   packed size is a high-quality reduction and the crystal facets never alias.
3. `python3 pack.py` (needs Pillow). This writes `assets/` with the macOS icns, the Windows ico,
   the tiles and installer images, the Linux png, svg and xpm, the web set (favicon svg/ico/png,
   apple-touch-icon without alpha, 192 and 512 px icons, maskable 512 px, `manifest.json`), the
   title-bar icon and the empty-editor watermarks.
4. Copy `assets/.` into `branding/overlay/`. The overlay replaces VSCodium's files after prepare.

The web page that links the SVG favicon and the apple-touch-icon is wired up with the server build.
