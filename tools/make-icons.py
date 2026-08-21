"""Generate the extension icons. Pure stdlib: no PIL, no ImageMagick.

The mark is three stacked bars of decreasing width - a ranked list - with the
top bar in the accent colour. It stays legible at 16px, which rules out any
finer detail.

Rendered at 4x and box-downsampled for antialiasing.

Run: python tools/make-icons.py
"""

import os
import struct
import zlib

SIZES = (16, 32, 48, 128)
SS = 4  # supersampling factor

BG = (14, 14, 16, 255)        # #0E0E10
ACCENT = (108, 123, 255, 255)  # #6C7BFF
INK = (243, 243, 244, 255)     # #F3F3F4
MUTE = (120, 120, 130, 255)

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'icons')


def blend(dst, src):
    """Straight alpha composite of src over dst."""
    a = src[3] / 255.0
    if a >= 1.0:
        return src
    if a <= 0.0:
        return dst
    return tuple(round(src[i] * a + dst[i] * (1 - a)) for i in range(3)) + (255,)


def render(size):
    """Render one icon at `size` px, supersampled then averaged down."""
    n = size * SS
    px = [[(0, 0, 0, 0) for _ in range(n)] for _ in range(n)]

    radius = n * 0.22

    def in_rounded_rect(x, y, x0, y0, x1, y1, r):
        cx = min(max(x, x0 + r), x1 - r)
        cy = min(max(y, y0 + r), y1 - r)
        return (x - cx) ** 2 + (y - cy) ** 2 <= r * r

    # background plate
    for y in range(n):
        for x in range(n):
            if in_rounded_rect(x + 0.5, y + 0.5, 0, 0, n, n, radius):
                px[y][x] = BG

    # three bars: widest and accented on top, narrowing downward
    bar_h = n * 0.11
    gap = n * 0.10
    left = n * 0.22
    widths = (0.56, 0.40, 0.26)
    colours = (ACCENT, INK, MUTE)
    total = 3 * bar_h + 2 * gap
    top = (n - total) / 2

    for i, (wf, col) in enumerate(zip(widths, colours)):
        y0 = top + i * (bar_h + gap)
        y1 = y0 + bar_h
        x0 = left
        x1 = left + n * wf
        r = bar_h / 2
        for y in range(int(y0) - 1, int(y1) + 2):
            if y < 0 or y >= n:
                continue
            for x in range(int(x0) - 1, int(x1) + 2):
                if x < 0 or x >= n:
                    continue
                if in_rounded_rect(x + 0.5, y + 0.5, x0, y0, x1, y1, r):
                    px[y][x] = blend(px[y][x], col)

    # box downsample for antialiasing
    out = []
    for y in range(size):
        row = []
        for x in range(size):
            r = g = b = a = 0
            for dy in range(SS):
                for dx in range(SS):
                    p = px[y * SS + dy][x * SS + dx]
                    # premultiply so transparent corners do not darken edges
                    pa = p[3]
                    r += p[0] * pa
                    g += p[1] * pa
                    b += p[2] * pa
                    a += pa
            if a == 0:
                row.append((0, 0, 0, 0))
            else:
                cnt = SS * SS
                row.append((round(r / a), round(g / a), round(b / a), round(a / cnt)))
        out.append(row)
    return out


def write_png(path, rows):
    size = len(rows)
    raw = bytearray()
    for row in rows:
        raw.append(0)  # filter type: none
        for px in row:
            raw += bytes(px)

    def chunk(tag, data):
        c = struct.pack('>I', len(data)) + tag + data
        return c + struct.pack('>I', zlib.crc32(tag + data) & 0xFFFFFFFF)

    png = b'\x89PNG\r\n\x1a\n'
    png += chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 6, 0, 0, 0))
    png += chunk(b'IDAT', zlib.compress(bytes(raw), 9))
    png += chunk(b'IEND', b'')

    with open(path, 'wb') as f:
        f.write(png)
    return len(png)


def main():
    os.makedirs(OUT, exist_ok=True)
    for s in SIZES:
        path = os.path.join(OUT, 'icon%d.png' % s)
        n = write_png(path, render(s))
        print('icon%d.png  %d bytes' % (s, n))


if __name__ == '__main__':
    main()
