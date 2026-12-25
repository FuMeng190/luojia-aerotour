"""Read-only LAS 1.2/1.4 streaming. Persist only derived 1 m statistics in tmpfs."""

import json
import struct
from pathlib import Path
import numpy as np

SRC = Path("/media/px4/PortableSSD/武大彩色点云")
SIZE = (1210, 1430)
E0, N0 = 533750.0, 3379470.0


def raster(target):
    """Histogram quantiles ignore lone high/low returns. No RGB is accessed."""
    stats = []
    hist = np.zeros((np.prod(SIZE), 260), np.uint16)
    for i in (1, 2, 3, 4):
        name = SRC / f"{i}.las"
        with name.open("rb") as f:
            hd = f.read(375)
            start, _, form, step, n = struct.unpack_from("<IIBHI", hd, 96)
            if n == 0:
                (n,) = struct.unpack_from("<Q", hd, 247)
            sx, sy, sz, xe, yn, zh, x1, x0, y1, y0, _, _ = struct.unpack_from("<12d", hd, 131)
            assert hd[:4] == b"LASF" and (form, step) in ((3, 34), (8, 38))
            info = dict(file=name.name, points=n, extent=[x0, x1, y0, y1], used=0)
            stats.append(info)
            print("LAS", info, flush=True)
            if x0 > 535180 or x1 < E0 or y0 > 3380680 or y1 < N0:
                info["status"] = "outside extent, header only"
                continue
            dt = np.dtype([("x", "<i4"), ("y", "<i4"), ("z", "<i4"), ("unused", f"V{step - 12}")])
            f.seek(start)
            for j in range(0, n, 3000000):
                count = min(3000000, n - j)
                a = np.fromfile(f, dt, count=count)
                if len(a) != count:
                    raise IOError("LAS truncated")
                mask = (
                    (a["y"] >= (N0 - yn) / sy)
                    & (a["y"] < (3380680 - yn) / sy)
                    & (a["x"] >= (E0 - xe) / sx)
                    & (a["x"] < (535180 - xe) / sx)
                    & (a["z"] >= (0 - zh) / sz)
                    & (a["z"] < (130 - zh) / sz)
                )
                if not mask.any():
                    continue
                x = (a["x"][mask] * sx + (xe - E0)).astype(np.int32)
                y = (a["y"][mask] * sy + (yn - N0)).astype(np.int32)
                z = ((a["z"][mask] * sz + zh - 0) * 2).astype(np.int32)
                np.add.at(hist, (y * 1430 + x, z), 1)
                info["used"] += len(x)
                if j % 90000000 == 0:
                    print("  scanned", j, "kept", info["used"], flush=True)
    out = np.full((4, len(hist)), np.nan, np.float32)
    for j in range(0, len(hist), 32000):
        h = hist[j : j + 32000]
        c = h.cumsum(axis=1, dtype=np.int32)
        total = c[:, -1]
        for k, q in enumerate([0.06, 0.5, 0.84, 0.95]):
            z = (c > (total * q)[:, None]).argmax(axis=1) * 0.5 + 0.25
            z[total < 3] = np.nan
            out[k, j : j + len(c)] = z
    np.savez_compressed(
        target,
        grids=out.reshape((4, *SIZE)),
        stats=json.dumps(stats),
        density=hist.sum(axis=1, dtype=np.uint32).reshape(SIZE),
    )
    print("Populated cells", np.isfinite(out[0]).mean(), stats, flush=True)


if __name__ == "__main__":
    import sys

    raster(Path(sys.argv[1]))
