"""Draws the Agent Office app icon: a pixel-art floating island (32x32 grid).

Writes src-tauri/icons/app-icon.svg and app-icon.png (1024 px, nearest-neighbour).
Run: python scripts/make-logo.py  (needs Pillow), then: npx --prefix ui tauri icon src-tauri/icons/app-icon.png
"""
from pathlib import Path
from PIL import Image

N = 32
OUT = Path(__file__).resolve().parent.parent / "src-tauri" / "icons"

C = {
    "G": "#6aa843", "g": "#4f8331",  # grass light / shade
    "D": "#7d5536", "d": "#5c3d26",  # dirt
    "T": "#7f8593", "t": "#555a68",  # stone underside
    "K": "#d2bd8f", "k": "#9a8560",  # castle stone
    "N": "#5c9c90", "n": "#3e6e66",  # teal roof
    "Y": "#ffd968",                  # lit window
    "R": "#e04848",                  # flag (the app's accent)
    "B": "#4c9fe0", "b": "#a6dbf7",  # water
    "L": "#ffcf5a",                  # lantern
    "W": "#eef3fb",                  # cloud
    "O": "#2a2f3a",                  # door
}

px: dict[tuple[int, int], str] = {}


def put(x, y, c):
    if 0 <= x < N and 0 <= y < N:
        px[(x, y)] = c


def row(y, x0, x1, light, dark, split):
    for x in range(x0, x1 + 1):
        put(x, y, dark if x >= split else light)


# --- clouds (behind everything) ---
for x, y in [(2, 27), (3, 27), (4, 27), (3, 26), (24, 28), (25, 28), (26, 28), (27, 28), (25, 27), (26, 27),
             (22, 6), (23, 6), (24, 6), (25, 6), (23, 5), (24, 5)]:
    put(x, y, "W")

# --- main island (centre x ~13) ---
cx = 14
row(17, 5, 22, "G", "g", 19)
row(18, 4, 23, "G", "g", 19)
row(19, 4, 23, "D", "d", 18)
row(20, 5, 22, "D", "d", 18)
for i, (a, b) in enumerate([(6, 21), (7, 20), (8, 19), (9, 18), (10, 17), (11, 16), (12, 15), (13, 14)]):
    row(21 + i, a, b, "T", "t", cx + 1)

# castle walls
for y in range(12, 17):
    row(y, 8, 19, "K", "k", 16)
for x in (8, 10, 17, 19):
    put(x, 11, "k" if x >= 16 else "K")
# keep (central tower)
for y in range(6, 12):
    row(y, 11, 16, "K", "k", 15)
for x in (11, 13, 15):
    put(x, 5, "k" if x >= 15 else "K")
put(16, 5, "k")
# teal cap on the side towers
for x in (8, 9):
    put(x, 11, "N")
for x in (18, 19):
    put(x, 11, "n")
# windows and door
for x, y in [(12, 8), (14, 8), (12, 10), (9, 14), (18, 14)]:
    put(x, y, "Y")
for x, y in [(13, 15), (14, 15), (13, 16), (14, 16)]:
    put(x, y, "O")
# flag
for y in (2, 3, 4):
    put(13, y, "t")
for x, y in [(14, 2), (15, 2), (16, 2), (14, 3), (15, 3)]:
    put(x, y, "R")
# tree on the left of the castle
for x, y in [(5, 14), (6, 14), (5, 15), (6, 15), (7, 15), (5, 13)]:
    put(x, y, "g" if y == 15 else "G")
put(6, 16, "D")

# waterfall from the left edge
for y in range(19, 31):
    put(5, y, "b" if y % 3 == 0 else "B")
    if y < 27:
        put(6, y, "B" if y % 3 else "b") if y > 20 else None

# --- small island, lower right ---
row(22, 24, 29, "G", "g", 28)
row(23, 24, 29, "D", "d", 28)
row(24, 25, 28, "T", "t", 27)
row(25, 26, 27, "T", "t", 27)
# little lab on it
for y in (20, 21):
    row(y, 25, 27, "K", "k", 27)
for x in (24, 25, 26, 27, 28):
    put(x, 19, "n" if x >= 27 else "N")
put(26, 21, "Y")

# block texture: Minecraft-like speckles and grass hanging over the dirt
for x, y, c in [(7, 19, "G"), (10, 19, "G"), (11, 19, "G"), (15, 19, "G"), (20, 19, "g"),
                (9, 20, "d"), (13, 20, "d"), (17, 20, "d"), (21, 20, "D"),
                (8, 22, "t"), (12, 21, "t"), (11, 23, "t"), (17, 22, "T"), (16, 24, "T"),
                (8, 17, "g"), (12, 18, "g"), (16, 17, "g"), (21, 18, "G"),
                (10, 13, "k"), (12, 15, "k"), (11, 7, "k"), (17, 13, "K"),
                (25, 23, "G"), (26, 24, "t")]:
    put(x, y, c)

# lantern trail between the islands
for x, y in [(22, 20), (24, 21) if False else (23, 21)]:
    put(x, y, "L")
put(21, 21, "L")


def sky(y):
    top, bot = (0x4f, 0x77, 0xc2), (0xb4, 0xcb, 0xee)
    t = y / (N - 1)
    return tuple(round(a + (b - a) * t) for a, b in zip(top, bot))


def hexrgb(h):
    h = h.lstrip("#")
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def inside(x, y, r=6):
    # rounded-square mask on the pixel grid (stepped corners, no anti-aliasing)
    for cx_, cy_ in [(r - 0.5, r - 0.5), (N - r - 0.5, r - 0.5), (r - 0.5, N - r - 0.5), (N - r - 0.5, N - r - 0.5)]:
        if (x < r or x >= N - r) and (y < r or y >= N - r):
            if abs(x - cx_) <= r and abs(y - cy_) <= r:
                return (x - cx_) ** 2 + (y - cy_) ** 2 <= (r + 0.15) ** 2
    return True


img = Image.new("RGBA", (N, N), (0, 0, 0, 0))
svg = [f'<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 {N} {N}" shape-rendering="crispEdges">']
for y in range(N):
    for x in range(N):
        if not inside(x, y):
            continue
        rgb = hexrgb(C[px[(x, y)]]) if (x, y) in px else sky(y)
        img.putpixel((x, y), rgb + (255,))
        svg.append(f'<rect x="{x}" y="{y}" width="1" height="1" fill="#{rgb[0]:02x}{rgb[1]:02x}{rgb[2]:02x}"/>')
svg.append("</svg>")

img.resize((1024, 1024), Image.NEAREST).save(OUT / "app-icon.png")
(OUT / "app-icon.svg").write_text("\n".join(svg) + "\n", encoding="utf-8")
print("ok", OUT / "app-icon.png")
