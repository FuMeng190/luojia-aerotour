"""Headless Blender entry point. Run commands and coordinate contract in blender_preview/README.md."""

import bpy
import os
import sys
import tempfile
import argparse
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
if os.environ.get("WHU_DEPS"):
    sys.path.insert(0, os.environ["WHU_DEPS"])
from whu_land import ROOT, MOD, MODEL, prepare
from whu_architecture import terrain, architecture, forest, batches
from whu_glb import Writer
from whu_lidar import raster


def main():
    cli = argparse.ArgumentParser()
    cli.add_argument("--cache", type=Path, help="Read precomputed statistics in RAM")
    cli.add_argument("--walls", type=Path, help="Derived facade RGB statistics in RAM")
    cli.add_argument("--output", type=Path, default=MOD)
    cli.add_argument("--preview", type=Path, default=ROOT / "blender_preview")
    cli.add_argument("--render-only", action="store_true")
    cli.add_argument("--skip-render", action="store_true")
    cli.add_argument("--width", type=int, default=1920)
    cli.add_argument("--samples", type=int, default=64)
    args = cli.parse_args(sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else [])
    args.output.mkdir(exist_ok=True, parents=True)
    path = args.output / (MODEL + ".glb")
    if not args.render_only:
        with tempfile.TemporaryDirectory(dir="/dev/shm") as work:
            grid = args.cache or Path(work) / "lidar.npz"
            if not args.cache:
                raster(grid)
            d = prepare(grid)
        bpy.ops.wm.read_factory_settings(use_empty=True)
        terrain(d)
        architecture(d)
        from whu_facades import bake
        from whu_wall_rgb import build_rgb

        with tempfile.TemporaryDirectory(dir="/dev/shm") as temp:
            colours = args.walls or Path(temp) / "walls.npz"
            if not args.walls:
                build_rgb(batches, d, colours)
            bake(batches, d, colours)
        d["trees"] = forest(d)
        # Validate each build before replacing any prior successful GLB.
        staged = Path(tempfile.mkdtemp(dir="/dev/shm")) / path.name
        Writer().export(staged, batches, d)
        batches.clear()
        from whu_validation import validate

        try:
            validate(staged, d)
            for src in [staged, staged.with_suffix(".json")]:
                dest = args.output / src.name
                dest.write_bytes(src.read_bytes())
        finally:
            staged.unlink(missing_ok=True)
            staged.with_suffix(".json").unlink(missing_ok=True)
            staged.parent.rmdir()
    if not args.skip_render:
        from whu_views import render

        render(path, args.preview, args.width, args.samples)


if __name__ == "__main__":
    main()
