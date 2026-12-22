"""Prepare photo treatments and texture overlays for the Revideo film.

Tifo's look uses real photos reworked into flat print-like colour: duotone
posters, halftone dot grids, high-contrast noir and an inked "drawn but real"
version. This script makes those versions from our credit-ready Wikimedia
photos and writes overlay textures. All output goes to the Revideo public
folder so the film can draw them.

Usage:
  python deploy/football-assets.py --slug vinicius-bench --storyboard data/football/stories/vinicius-bench/revideo.json --out apps/football-video/public/assets/vinicius-bench

Treatments: original, noir, blue, gold, magenta, teal, ink
Output name: <stem>__<treatment>.jpg
"""
import argparse
import json
import math
import random
from pathlib import Path

from PIL import Image, ImageChops, ImageEnhance, ImageFilter, ImageOps

ROOT = Path(__file__).resolve().parent.parent

DUOTONES = {
    "blue": ((9, 26, 92), (186, 226, 255)),
    "gold": ((44, 22, 0), (255, 208, 92)),
    "magenta": ((66, 6, 40), (255, 198, 220)),
    "teal": ((4, 48, 48), (168, 244, 230)),
    "noir": ((6, 6, 8), (246, 240, 226)),
}

PALETTES = {
    # name -> (background, ink, accent, paper)
    "pink": ("#F04F7E", "#141414", "#FFD23F", "#FFF4E4"),
    "blue": ("#1F4FD8", "#141414", "#FFD23F", "#FFF4E4"),
    "yellow": ("#FFD23F", "#161616", "#F04F7E", "#FFF9EE"),
    "red": ("#E63B3B", "#141414", "#FFD23F", "#FFF4E4"),
    "teal": ("#0D8F8A", "#0D0D0D", "#FFD23F", "#FFF4E4"),
    "cream": ("#FFF1DC", "#161616", "#E63B3B", "#161616"),
    "navy": ("#101C3D", "#F6F0E4", "#FFD23F", "#FFF4E4"),
}


def hex_rgb(value):
    value = value.lstrip("#")
    return tuple(int(value[i:i + 2], 16) for i in (0, 2, 4))


def open_photo(path: Path, max_w=1800) -> Image.Image:
    img = ImageOps.exif_transpose(Image.open(path)).convert("RGB")
    if img.width > max_w:
        img = img.resize((max_w, round(img.height * max_w / img.width)), Image.LANCZOS)
    return img


def duotone(img: Image.Image, dark, light) -> Image.Image:
    gray = ImageOps.autocontrast(img.convert("L"), cutoff=(1, 1))
    gray = ImageEnhance.Contrast(gray).enhance(1.25)
    gray = gray.point(lambda v: int(255 * ((v / 255) ** 1.1)))
    channels = []
    for channel in range(3):
        d = dark[channel]
        l = light[channel]
        channels.append(gray.point([int(d + (l - d) * i / 255) for i in range(256)]))
    return Image.merge("RGB", channels)


def ink_treatment(img: Image.Image) -> Image.Image:
    """Posterised screen-print look with ink outlines: drawn, but still real."""
    gray = ImageOps.autocontrast(img.convert("L"), cutoff=(2, 2))
    soft = gray.filter(ImageFilter.GaussianBlur(2.2))
    poster = ImageOps.posterize(soft, 2)  # 4 grey levels
    base = duotone(poster, (16, 22, 40), (249, 235, 208))
    edges = soft.filter(ImageFilter.FIND_EDGES)
    edges = ImageOps.autocontrast(edges, cutoff=(20, 20))
    edges = edges.point(lambda v: 255 if v > 140 else 0)
    lines = ImageOps.invert(edges).filter(ImageFilter.MinFilter(3))
    lines = lines.point(lambda v: 255 if v > 128 else 0)
    ink = Image.new("RGB", img.size, (14, 14, 18))
    return Image.composite(ink, base, lines)


def save_jpg(img: Image.Image, path: Path, quality=88):
    path.parent.mkdir(parents=True, exist_ok=True)
    img.convert("RGB").save(path, "JPEG", quality=quality, optimize=True, progressive=True)


def make_dots(out: Path, name: str, color: str, spacing=34, radius=6, fade="none", alpha=255):
    w, h = 1920, 1080
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    px = img.load()
    rgb = hex_rgb(color)
    for gy, y in enumerate(range(spacing // 2, h, spacing)):
        offset = (spacing // 2) if gy % 2 else 0
        for x in range(offset, w, spacing):
            a = alpha
            if fade == "right":
                a = int(alpha * (x / w))
            elif fade == "left":
                a = int(alpha * (1 - x / w))
            elif fade == "bottom":
                a = int(alpha * (y / h))
            elif fade == "top":
                a = int(alpha * (1 - y / h))
            for dy in range(-radius, radius + 1):
                for dx in range(-radius, radius + 1):
                    if dx * dx + dy * dy <= radius * radius:
                        xx, yy = x + dx, y + dy
                        if 0 <= xx < w and 0 <= yy < h:
                            px[xx, yy] = (rgb[0], rgb[1], rgb[2], a)
    img.save(out / name)


def make_grain(out: Path, name="grain.png", count=9000, seed=7):
    random.seed(seed)
    img = Image.new("RGBA", (1920, 1080), (0, 0, 0, 0))
    px = img.load()
    for _ in range(count):
        x = random.randrange(1920)
        y = random.randrange(1080)
        light = random.random() > 0.45
        a = random.randint(10, 46)
        px[x, y] = (255, 255, 255, a) if light else (0, 0, 0, a)
    img.save(out / name)


def make_paper(out: Path, name="paper-pink.png", bg="#FFF1DC", accent="#F04F7E", seed=11):
    random.seed(seed)
    w, h = 1920, 1080
    img = Image.new("RGB", (w, h), hex_rgb(bg))
    px = img.load()
    for _ in range(5200):
        x = random.randrange(w)
        y = random.randrange(h)
        c = hex_rgb(accent) if random.random() > 0.5 else (0, 0, 0)
        a = random.random() * 0.10
        r, g, b = px[x, y]
        px[x, y] = (int(r * (1 - a) + c[0] * a), int(g * (1 - a) + c[1] * a), int(b * (1 - a) + c[2] * a))
    img.save(out / name, quality=90)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--slug", required=True)
    parser.add_argument("--storyboard", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--images-dir", default=None)
    args = parser.parse_args()

    story_path = Path(args.storyboard)
    if not story_path.is_absolute():
        story_path = ROOT / story_path
    out = Path(args.out)
    if not out.is_absolute():
        out = ROOT / out
    out.mkdir(parents=True, exist_ok=True)
    story = json.loads(story_path.read_text(encoding="utf-8"))

    # Find each photo: file name and treatments requested by scenes.
    jobs = {}
    for scene in story.get("scenes", []):
        visual = scene.get("visual") or {}
        for key in ("photo", "photo2", "photo3"):
            photo = visual.get(key)
            if isinstance(photo, dict) and photo.get("file"):
                treatments = photo.get("treatments") or [photo.get("treatment") or "original"]
                for treatment in treatments:
                    jobs.setdefault(Path(photo["file"]).name, set()).add(treatment)
        for photo in visual.get("photos") or []:
            if isinstance(photo, dict) and photo.get("file"):
                for treatment in photo.get("treatments") or [photo.get("treatment") or "original"]:
                    jobs.setdefault(Path(photo["file"]).name, set()).add(treatment)

    thumb = story.get("thumbnail") or {}
    thumb_images = thumb.get("images") or []
    thumb_treatments = thumb.get("treatments") if isinstance(thumb.get("treatments"), list) else None
    for i, name in enumerate(thumb_images):
        if not name:
            continue
        treatment = thumb_treatments[i] if thumb_treatments and i < len(thumb_treatments) else (thumb.get("treatment") or "original")
        jobs.setdefault(Path(name).name, set()).add(treatment)

    # Locate source images (explicit dir, then research folders).
    def find_image(name):
        candidates = []
        if args.images_dir:
            candidates.append(Path(args.images_dir) / name)
        candidates.append(ROOT / "data" / "football" / "stories" / args.slug / "images" / name)
        candidates.extend((ROOT / "data" / "football" / "research").glob(f"*/images/{name}"))
        for candidate in candidates:
            if candidate.exists():
                return candidate
        raise FileNotFoundError(f"Image not found: {name}")

    manifest = {"photos": {}, "overlays": {}, "palettes": PALETTES}
    for name, treatments in sorted(jobs.items()):
        src = find_image(name)
        img = open_photo(src)
        stem = Path(name).stem
        for treatment in sorted(treatments):
            key = f"{stem}__{treatment}.jpg"
            target = out / key
            if treatment == "original":
                save_jpg(img, target)
            elif treatment in DUOTONES:
                save_jpg(duotone(img, *DUOTONES[treatment]), target)
            elif treatment == "ink":
                save_jpg(ink_treatment(img), target)
            else:
                raise ValueError(f"Unknown treatment: {treatment}")
            manifest["photos"][f"{name}::{treatment}"] = {"file": key, "width": img.width, "height": img.height}
            print(f"  photo {key} ({img.width}x{img.height})")

    # Overlays and textures.
    make_dots(out, "dots-light.png", "#FFF6E8", spacing=34, radius=6, alpha=140)
    make_dots(out, "dots-dark.png", "#141414", spacing=34, radius=6, alpha=120)
    make_dots(out, "dots-fade-right.png", "#FFF6E8", spacing=34, radius=6, fade="right", alpha=190)
    make_dots(out, "dots-fade-left.png", "#FFF6E8", spacing=34, radius=6, fade="left", alpha=190)
    make_dots(out, "dots-fade-bottom.png", "#141414", spacing=34, radius=6, fade="bottom", alpha=170)
    make_grain(out)
    make_paper(out)
    for name in ("dots-light.png", "dots-dark.png", "dots-fade-right.png", "dots-fade-left.png", "dots-fade-bottom.png", "grain.png", "paper-pink.png"):
        manifest["overlays"][name] = f"/assets/{args.slug}/{name}"

    (out / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print(f"Assets ready: {len(manifest['photos'])} photos + {len(manifest['overlays'])} overlays -> {out}")


if __name__ == "__main__":
    main()
