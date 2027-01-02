"""Clean vertical art for Drift Into Nature Shorts (1080x1920).

Two modes:
  overlay  transparent PNG text cards (hook + place labels) used by the renderer
  cover    9:16 cover image with a strong hook, 4K badge and channel line

Pure Pillow + ffmpeg (frame grab). No paid service.

Usage:
  python deploy/make-shorts-art.py --mode overlay \
      --hook "Places in Switzerland that look unreal" \
      --labels "LAKE · SWITZERLAND|ALPS · SWITZERLAND|VALLEY · SWITZERLAND" \
      --out-dir tmp/shorts-art
  python deploy/make-shorts-art.py --mode cover --video exports/...mp4 --at 4 \
      --title "Places in Switzerland that look unreal" --subtitle "SWITZERLAND • 4K UHD" \
      --tag 4K --channel "DRIFT INTO NATURE" --out exports/.../slug-thumb-a
"""
import argparse
import subprocess
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw, ImageEnhance, ImageFilter, ImageFont, ImageStat

SANS_BOLD = ["bahnschrift.ttf", "segoeuib.ttf", "arialbd.ttf", "DejaVuSans-Bold.ttf", "LiberationSans-Bold.ttf"]
SANS_REG = ["segoeui.ttf", "arial.ttf", "DejaVuSans.ttf", "LiberationSans-Regular.ttf"]
SERIF_BOLD = ["georgiab.ttf", "georgia.ttf", "DejaVuSerif-Bold.ttf", "LiberationSerif-Bold.ttf"]


def find_font(candidates):
    for name in candidates:
        for folder in [Path("C:/Windows/Fonts"), Path("/usr/share/fonts/truetype"), Path("/usr/share/fonts")]:
            if not folder.exists():
                continue
            for path in folder.rglob(name):
                return str(path)
    return None


def font(kind, size):
    table = {"bold": SANS_BOLD, "regular": SANS_REG, "serif": SERIF_BOLD}
    path = find_font(table[kind])
    if not path:
        return ImageFont.load_default()
    return ImageFont.truetype(path, size)


def wrap(draw, text, font_obj, max_width):
    words = text.split()
    lines, current = [], ""
    for word in words:
        test = f"{current} {word}".strip()
        if draw.textlength(test, font=font_obj) <= max_width or not current:
            current = test
        else:
            lines.append(current)
            current = word
    if current:
        lines.append(current)
    return lines


def fit(draw, text, max_width, max_height, start, minimum, kind="bold", max_lines=3):
    size = start
    while size >= minimum:
        f = font(kind, size)
        lines = wrap(draw, text, f, max_width)
        line_h = round(size * 1.14)
        widest = max((draw.textlength(line, font=f) for line in lines), default=0)
        if len(lines) <= max_lines and line_h * len(lines) <= max_height and widest <= max_width:
            return f, lines, line_h, size
        size -= 4
    f = font(kind, minimum)
    lines = wrap(draw, text, f, max_width)[:max_lines]
    return f, lines, round(minimum * 1.14), minimum


def shadow_text(layer, xy, text, font_obj, fill, offset=4, blur=9, alpha=210):
    shadow = Image.new("RGBA", layer.size, (0, 0, 0, 0))
    sd = ImageDraw.Draw(shadow)
    # Soft dark halo plus a thin edge so white text stays clear on bright rock and sky.
    for dx, dy in [(-3, 0), (3, 0), (0, -3), (0, 3)]:
        sd.text((xy[0] + dx, xy[1] + dy), text, font=font_obj, fill=(0, 0, 0, 130))
    sd.text((xy[0] + offset * 0.6, xy[1] + offset), text, font=font_obj, fill=(0, 0, 0, alpha))
    shadow = shadow.filter(ImageFilter.GaussianBlur(blur))
    layer.alpha_composite(shadow)
    ImageDraw.Draw(layer).text(xy, text, font=font_obj, fill=fill)


def tracked_width(draw, text, font_obj, tracking):
    return sum(draw.textlength(ch, font=font_obj) + tracking for ch in text) - tracking if text else 0


def tracked_text(draw, xy, text, font_obj, fill, tracking):
    x, y = xy
    for ch in text:
        draw.text((x, y), ch, font=font_obj, fill=fill)
        x += draw.textlength(ch, font=font_obj) + tracking


def overlay_art(args):
    w, h = 1080, 1920
    out = Path(args.out_dir)
    out.mkdir(parents=True, exist_ok=True)
    # Hook card: clean white title case sans, centered in the upper-middle safe zone.
    title = " ".join(str(args.hook).split())
    hook_file = out / "hook.png"
    if title:
        hook = Image.new("RGBA", (w, h), (0, 0, 0, 0))
        probe = ImageDraw.Draw(hook)
        f, lines, line_h, size = fit(probe, title, int(w * 0.80), 300, 92, 60, "bold", max_lines=3)
        total = line_h * len(lines)
        y = int(h * 0.30 - total / 2)
        for line in lines:
            width = probe.textlength(line, font=f)
            shadow_text(hook, ((w - width) / 2, y), line, f, (255, 255, 255, 255), offset=6, blur=10)
            y += line_h
        hook.save(hook_file)
    elif hook_file.exists():
        hook_file.unlink()

    # Place label cards: small uppercase tracked line with a thin gold underline.
    labels = [part.strip() for part in str(args.labels or "").split("|") if part.strip()]
    for index, label in enumerate(labels, start=1):
        card = Image.new("RGBA", (w, h), (0, 0, 0, 0))
        probe = ImageDraw.Draw(card)
        text = label.upper()
        lf = font("bold", 48)
        tracking = 5
        width = tracked_width(probe, text, lf, tracking)
        if width > w * 0.86:
            lf = font("bold", 38)
            tracking = 4
            width = tracked_width(probe, text, lf, tracking)
        x = (w - width) / 2
        y = int(h * 0.165)
        layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
        ld = ImageDraw.Draw(layer)
        for dy in (-3, 3):
            cx = x
            for ch in text:
                ld.text((cx, y + dy), ch, font=lf, fill=(0, 0, 0, 140))
                cx += ld.textlength(ch, font=lf) + tracking
        cx = x
        for ch in text:
            ld.text((cx, y + 5), ch, font=lf, fill=(0, 0, 0, 220))
            cx += ld.textlength(ch, font=lf) + tracking
        layer = layer.filter(ImageFilter.GaussianBlur(5))
        card.alpha_composite(layer)
        draw = ImageDraw.Draw(card)
        tracked_text(draw, (x, y), text, lf, (255, 255, 255, 255), tracking)
        line_w = 64
        draw.rectangle(((w - line_w) / 2, y + 62, (w + line_w) / 2, y + 66), fill=(245, 214, 150, 235))
        card.save(out / f"label-{index}.png")
    print(f"overlay cards saved: hook.png + {len(labels)} label(s) in {out}")


def extract_frame(video, at, out_path):
    subprocess.run(
        ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-ss", f"{max(0.0, at):.2f}",
         "-i", str(video), "-frames:v", "1", "-q:v", "2", str(out_path)],
        check=True,
    )


def cover_crop(image, width, height):
    ratio = max(width / image.width, height / image.height)
    resized = image.resize((round(image.width * ratio), round(image.height * ratio)), Image.LANCZOS)
    left = (resized.width - width) // 2
    top = (resized.height - height) // 2
    return resized.crop((left, top, left + width, top + height))


def bottom_shade(image, top=0.55, strength=150):
    w, h = image.size
    overlay = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    px = overlay.load()
    y0 = int(h * top)
    for y in range(y0, h):
        t = (y - y0) / max(1, h - y0)
        alpha = int(strength * (t ** 1.4))
        for x in range(w):
            px[x, y] = (3, 9, 14, alpha)
    return Image.alpha_composite(image.convert("RGBA"), overlay).convert("RGB")


def cover_art(args):
    w, h = 1080, 1920
    out_base = Path(args.out)
    out_base.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        frame_path = Path(tmp) / "frame.jpg"
        try:
            extract_frame(args.video, args.at, frame_path)
        except Exception:
            extract_frame(args.video, 0, frame_path)
        frame = Image.open(frame_path).convert("RGB")
    image = cover_crop(frame, w, h)
    image = ImageEnhance.Contrast(image).enhance(1.08)
    image = ImageEnhance.Brightness(image).enhance(1.02)
    image = ImageEnhance.Color(image).enhance(1.34)
    image = ImageEnhance.Contrast(image).enhance(1.10)
    image = image.filter(ImageFilter.UnsharpMask(radius=2.0, percent=90, threshold=2))
    clean = not (args.title.strip() or args.subtitle.strip() or args.tag.strip() or args.channel.strip())
    if not clean:
        image = bottom_shade(image, 0.52, 140)
    base = image.convert("RGBA")
    ivory = (255, 255, 255, 255)
    soft = (240, 243, 246, 255)
    margin = 66

    # Top-left white quality box (true resolution only).
    badge = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    bd = ImageDraw.Draw(badge)
    if args.tag:
        main_font = font("bold", 62)
        small_font = font("bold", 22)
        main_text = args.tag.upper()
        small_text = "ULTRA HD" if main_text == "4K" else ""
        main_w = bd.textlength(main_text, font=main_font)
        small_w = bd.textlength(small_text, font=small_font) if small_text else 0
        pad_x, pad_y, gap = 26, 16, 10
        box_w = int(max(main_w, small_w) + pad_x * 2)
        box_h = int(pad_y * 2 + 66 + (28 + gap if small_text else 0))
        x, y = margin, 96
        bd.rectangle((x, y, x + box_w, y + box_h), fill=(248, 247, 244, 246))
        bd.text((x + pad_x, y + pad_y - 8), main_text, font=main_font, fill=(9, 13, 17, 255))
        if small_text:
            bd.text((x + pad_x, y + pad_y + 66 + gap), small_text, font=small_font, fill=(9, 13, 17, 255))
    base.alpha_composite(badge)

    # Big hook title in the lower-middle safe zone.
    probe = ImageDraw.Draw(base)
    title = " ".join(str(args.title).split())
    f, lines, line_h, size = fit(probe, title, int(w * 0.84), 430, 112, 68, "bold", max_lines=3)
    total = line_h * len(lines)
    sub_h = 64 if args.subtitle else 0
    y = int(h * 0.68 - (total + sub_h) / 2)
    for line in lines:
        width = probe.textlength(line, font=f)
        shadow_text(base, ((w - width) / 2, y), line, f, ivory, offset=7, blur=12)
        y += line_h
    if args.subtitle:
        sub_font = font("bold", 32)
        sub_text = str(args.subtitle).upper()
        tr = 4
        width = tracked_width(ImageDraw.Draw(base), sub_text, sub_font, tr)
        y += 10
        layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
        ld = ImageDraw.Draw(layer)
        cx = (w - width) / 2
        for ch in sub_text:
            ld.text((cx, y + 4), ch, font=sub_font, fill=(0, 0, 0, 210))
            cx += ld.textlength(ch, font=sub_font) + tr
        layer = layer.filter(ImageFilter.GaussianBlur(6))
        base.alpha_composite(layer)
        tracked_text(ImageDraw.Draw(base), ((w - width) / 2, y), sub_text, sub_font, soft, tr)

    if args.channel:
        brand_font = font("bold", 24)
        brand = args.channel.upper()
        tr = 5
        draw = ImageDraw.Draw(base)
        width = tracked_width(draw, brand, brand_font, tr)
        tracked_text(draw, ((w - width) / 2, h - 96), brand, brand_font, (245, 246, 248, 235), tr)

    base.convert("RGB").save(f"{out_base}.jpg", "JPEG", quality=92, optimize=True)
    print(f"short cover saved: {out_base}.jpg ({w}x{h})")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=["overlay", "cover"], required=True)
    parser.add_argument("--hook", default="")
    parser.add_argument("--labels", default="")
    parser.add_argument("--out-dir", default="tmp/shorts-art")
    parser.add_argument("--video", default="")
    parser.add_argument("--at", type=float, default=1.0)
    parser.add_argument("--title", default="")
    parser.add_argument("--subtitle", default="")
    parser.add_argument("--tag", default="")
    parser.add_argument("--channel", default="")
    parser.add_argument("--out", default="")
    args = parser.parse_args()
    if args.mode == "overlay":
        overlay_art(args)
    else:
        cover_art(args)


if __name__ == "__main__":
    main()
