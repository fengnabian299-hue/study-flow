import struct
import zlib
from pathlib import Path


def make_png(size: int) -> bytes:
    """Generate a crisp RGBA PNG icon in Forest Green (#1B412D), Mist Green (#DDE7DF), and Bright Green (#30BD19)."""
    rows = []
    cx = (size - 1) / 2.0
    cy = (size - 1) / 2.0
    r_box = size * 0.44
    corner = size * 0.22
    ring_cy = size * 0.54
    ring_r = size * 0.27
    ring_w = max(2.0, size * 0.068)

    for y in range(size):
        row = bytearray([0])  # filter type 0
        for x in range(size):
            # Rounded square SDF
            dx = max(abs(x - cx) - (r_box - corner), 0.0)
            dy = max(abs(y - cy) - (r_box - corner), 0.0)
            dist_box = (dx * dx + dy * dy) ** 0.5 - corner

            if dist_box > 0.8:
                row.extend((0, 0, 0, 0))
                continue

            alpha = 255 if dist_box < -0.5 else int(255 * (0.8 - dist_box) / 1.3)
            # Forest green gradient background (#133020 -> #1B412D -> #23553B)
            t = (x + y) / max(1.0, 2.0 * size)
            r = int(19 + t * 18)
            g = int(48 + t * 38)
            b = int(32 + t * 26)

            # Top stopwatch crown pill
            if abs(x - cx) <= size * 0.11 and abs(y - size * 0.17) <= size * 0.032:
                r, g, b = 221, 231, 223

            # Stopwatch ring
            rdx = x - cx
            rdy = y - ring_cy
            rdist = (rdx * rdx + rdy * rdy) ** 0.5
            if abs(rdist - ring_r) <= ring_w / 2.0:
                # Bright green arc for ~270 deg, Mist green track for the rest
                if not (rdx < 0 and rdy < -ring_r * 0.15):
                    r, g, b = 48, 189, 25
                else:
                    r, g, b = 155, 182, 164

            # Clock hands
            # Vertical minute hand (Mist green)
            if abs(x - cx) <= max(1.2, size * 0.026) and (ring_cy - ring_r * 0.58) <= y <= ring_cy:
                r, g, b = 221, 231, 223
            # Angled hour hand (Bright green)
            if rdx >= -1 and abs(rdy - 0.55 * rdx) <= max(1.3, size * 0.028) and rdist <= ring_r * 0.52:
                r, g, b = 48, 189, 25
            # Center dot
            if rdist <= max(1.8, size * 0.045):
                r, g, b = 221, 231, 223

            row.extend((r, g, b, max(0, min(255, alpha))))
        rows.append(bytes(row))

    raw = b"".join(rows)

    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")


def build_ico(out_path: Path):
    sizes = [16, 32, 48, 64, 256]
    pngs = [make_png(s) for s in sizes]
    header = struct.pack("<HHH", 0, 1, len(sizes))
    entries = []
    offset = 6 + 16 * len(sizes)
    for s, data in zip(sizes, pngs):
        w = 0 if s == 256 else s
        h = 0 if s == 256 else s
        entries.append(struct.pack("<BBBBHHII", w, h, 0, 0, 1, 32, len(data), offset))
        offset += len(data)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_bytes(header + b"".join(entries) + b"".join(pngs))
    # Also save 256x256 PNG for Android & docs
    (out_path.parent.parent / "web" / "icon-256.png").write_bytes(pngs[-1])


if __name__ == "__main__":
    build_ico(Path(r"D:\Codex\StudyFlow\desktop\studyflow.ico"))
    print("Generated studyflow.ico and icon-256.png")
