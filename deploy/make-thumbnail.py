"""Premium YouTube thumbnail maker (1280x720), built from market data.

Mined winners (PureScape 8K, Scenic Relaxation, Relaxation Film) share one
recipe: a vivid full-bleed frame, one huge single-word topic name, a small
quality tag, and a small channel line. This tool makes that recipe cleanly.

Styles:
  center  big serif title centered, small subtitle, optional tag bottom-left
          and channel line bottom-center (default, matches niche leaders)
  left    editorial left-aligned title with a dark left gradient
  minimal clean cinematic card like nature-ambient leaders: thin white serif
          title with wide tracking, soft shadow, small gold 4K tag, no clutter

Do not set a quality tag (4K/8K) unless the uploaded file really has that
resolution. Pillow only; no paid AI service.

Usage:
  python deploy/make-thumbnail.py --video clip.mp4 --at 3 --title "RIVERS" \
      --subtitle "How Water Shapes the Land" --tag "4K" \
      --channel "DRIFT INTO NATURE" --out exports/nature/slug/slug-thumb
"""
import argparse
import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw, ImageEnhance, ImageFilter, ImageFont, ImageStat

W, H = 1280, 720


def find_font(candidates):
    for name in candidates:
        for folder in [Path("C:/Windows/Fonts"), Path("/usr/share/fonts/truetype"), Path("/usr/share/fonts")]:
            if not folder.exists():
                continue
            for path in folder.rglob(name):
                return str(path)
    return None


SERIF_BOLD = ["georgiab.ttf", "DejaVuSerif-Bold.ttf", "LiberationSerif-Bold.ttf"]
SERIF_REG = ["georgia.ttf", "DejaVuSerif.ttf", "LiberationSerif-Regular.ttf"]
SANS_BOLD = ["bahnschrift.ttf", "segoeuib.ttf", "arialbd.ttf", "DejaVuSans-Bold.ttf"]
SANS_REG = ["segoeui.ttf", "arial.ttf", "DejaVuSans.ttf"]


def font(kind, size):
    table = {"serif": SERIF_BOLD, "serifreg": SERIF_REG, "bold": SANS_BOLD, "regular": SANS_REG}
    path = find_font(table[kind])
    if not path:
        return ImageFont.load_default()
    return ImageFont.truetype(path, size)


def extract_frame(video, at_seconds, out_path):
    if Path(video).suffix.lower() in {".jpg", ".jpeg", ".png", ".webp"}:
        Image.open(video).convert("RGB").save(out_path, "JPEG", quality=95)
        return
    cmd = [
        "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
        "-ss", f"{max(0.0, at_seconds):.2f}", "-i", str(video),
        "-frames:v", "1", "-q:v", "2", str(out_path),
    ]
    subprocess.run(cmd, check=True)


def cover_crop(image, width, height):
    ratio = max(width / image.width, height / image.height)
    resized = image.resize((round(image.width * ratio), round(image.height * ratio)), Image.LANCZOS)
    left = (resized.width - width) // 2
    top = (resized.height - height) // 2
    return resized.crop((left, top, left + width, top + height))


def _clamp(v):
    return max(0, min(255, int(round(v))))


def split_tone(image, strength=1.0):
    """Balanced cinema split tone: cool teal shadows, warm clean highlights.

    Done with per-channel LUTs, so it is fast in pure Pillow and never harsh.
    """
    r, g, b = image.split()
    r_lut = [_clamp(i + strength * (7.0 * (i / 255) ** 2 - 2.0)) for i in range(256)]
    g_lut = [_clamp(i + strength * (2.0 * (i / 255) * (1 - i / 255) * 4 - 1.0)) for i in range(256)]
    b_lut = [_clamp(i + strength * (8.0 * (1 - i / 255) ** 2 - 5.0 * (i / 255) ** 1.5)) for i in range(256)]
    return Image.merge("RGB", (r.point(r_lut), g.point(g_lut), b.point(b_lut)))


def grade(image, mood="vivid"):
    """Vivid, clear grade like the niche leaders, without clipping colours."""
    if mood == "dark":
        # Dim, deep look: night calm-rain leaders use low light and warm highlights.
        image = ImageEnhance.Brightness(image).enhance(0.78)
        image = ImageEnhance.Contrast(image).enhance(1.20)
        image = ImageEnhance.Color(image).enhance(1.10)
        image = split_tone(image, 0.5)
        image = image.filter(ImageFilter.UnsharpMask(radius=2.0, percent=70, threshold=2))
        return image
    # Strong, clean colour like the leading channels use: rich greens and blues,
    # clear contrast and a gentle teal/warm split tone so the picture pops.
    image = ImageEnhance.Contrast(image).enhance(1.13)
    image = ImageEnhance.Brightness(image).enhance(1.03)
    image = split_tone(image, 1.0)
    image = ImageEnhance.Color(image).enhance(1.34)
    image = image.filter(ImageFilter.UnsharpMask(radius=2.0, percent=95, threshold=2))
    return image


def frame_score(image):
    """Pick the sharpest, richest, well-exposed frame from a short window."""
    small = image.resize((320, 180), Image.BILINEAR)
    gray = small.convert("L")
    edges = gray.filter(ImageFilter.FIND_EDGES)
    sharp = ImageStat.Stat(edges).stddev[0]
    contrast = ImageStat.Stat(gray).stddev[0]
    sat = ImageStat.Stat(small.convert("HSV")).mean[1]
    bright = ImageStat.Stat(gray).mean[0]
    penalty = 0.0 if 45 <= bright <= 215 else abs(bright - 130) * 1.4
    return sharp * 1.0 + contrast * 0.55 + sat * 0.85 - penalty * 0.6


def best_frame(video, at, window, tmp_dir):
    """Extract one frame (or the best of several in a window) and return RGB."""
    if Path(video).suffix.lower() in {".jpg", ".jpeg", ".png", ".webp"} or window <= 0.3:
        frame_path = Path(tmp_dir) / "frame.jpg"
        try:
            extract_frame(video, at, frame_path)
        except Exception:
            extract_frame(video, 0, frame_path)
        return Image.open(frame_path).convert("RGB")
    best, best_score = None, -1e9
    for index in range(5):
        frame_path = Path(tmp_dir) / f"frame-{index}.jpg"
        try:
            extract_frame(video, at + window * index / 4, frame_path)
            candidate = Image.open(frame_path).convert("RGB")
        except Exception:
            continue
        score = frame_score(candidate)
        if score > best_score:
            best, best_score = candidate, score
        frame_path.unlink(missing_ok=True)
    if best is None:
        frame_path = Path(tmp_dir) / "frame.jpg"
        extract_frame(video, at, frame_path)
        best = Image.open(frame_path).convert("RGB")
    return best


def vignette(image, strength=0.22):
    mask = Image.new("L", (W, H), 0)
    draw = ImageDraw.Draw(mask)
    draw.ellipse((-W * 0.22, -H * 0.32, W * 1.22, H * 1.32), fill=255)
    mask = mask.filter(ImageFilter.GaussianBlur(150))
    dark = Image.new("RGB", (W, H), (3, 7, 11))
    blended = Image.composite(image, dark, mask)
    return Image.blend(image, blended, strength * 4 if strength < 0.25 else 1.0)


def bottom_shade(image):
    """Soft dark band at the bottom for the small tag/brand line."""
    overlay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    px = overlay.load()
    for y in range(int(H * 0.70), H):
        t = max(0.0, (y - H * 0.70) / (H * 0.30))
        alpha = int(120 * (t ** 1.5))
        for x in range(W):
            px[x, y] = (3, 8, 12, alpha)
    return Image.alpha_composite(image.convert("RGBA"), overlay).convert("RGB")


def left_gradient(image):
    overlay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    px = overlay.load()
    for x in range(W):
        strength = max(0.0, 1.0 - x / (W * 0.62))
        alpha = int(190 * (strength ** 1.35))
        for y in range(H):
            px[x, y] = (3, 9, 14, alpha)
    return Image.alpha_composite(image.convert("RGBA"), overlay).convert("RGB")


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


def fit_font(kind, draw, text, max_width, max_height, start, minimum, max_lines=2):
    size = start
    while size >= minimum:
        f = font(kind, size)
        lines = wrap(draw, text, f, max_width)
        line_height = round(size * 1.06)
        widest = max((draw.textlength(ln, font=f) for ln in lines), default=0)
        if len(lines) <= max_lines and line_height * len(lines) <= max_height and widest <= max_width:
            return f, lines, line_height, size
        size -= 4
    f = font(kind, minimum)
    lines = wrap(draw, text, f, max_width)[:max_lines]
    return f, lines, round(minimum * 1.06), minimum


def shadow_text(base, xy, text, font_obj, fill, offset=4, blur=7):
    """Draw text with a soft drop shadow for strong small-size legibility."""
    shadow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    sd = ImageDraw.Draw(shadow)
    sd.text((xy[0] + offset, xy[1] + offset), text, font=font_obj, fill=(0, 0, 0, 220))
    shadow = shadow.filter(ImageFilter.GaussianBlur(blur))
    base.alpha_composite(shadow)
    draw = ImageDraw.Draw(base)
    draw.text(xy, text, font=font_obj, fill=fill)


def tracked_text(draw, xy, text, font_obj, fill, tracking=6):
    x, y = xy
    for char in text:
        draw.text((x, y), char, font=font_obj, fill=fill)
        x += draw.textlength(char, font=font_obj) + tracking
    return x


def badge(base, x, y, main, small="", anchor="left", bottom=None):
    """White quality box with dark text, like the leading 4K/8K channels.

    It keeps the resolution tag readable at small sizes (mobile home feed).
    Only call it with the true resolution of the uploaded file.
    """
    probe = ImageDraw.Draw(base)
    main_font = font("bold", 58)
    small_font = font("bold", 20)
    main_w = probe.textlength(main, font=main_font)
    small_w = probe.textlength(small, font=small_font) if small else 0
    pad_x, pad_y, gap = 22, 14, 10
    box_w = int(max(main_w, small_w) + pad_x * 2)
    box_h = int(pad_y * 2 + 64 + (26 + gap if small else 0))
    if anchor == "right":
        x -= box_w
    if bottom is not None:
        y = bottom - box_h
    draw = ImageDraw.Draw(base)
    draw.rectangle((x, y, x + box_w, y + box_h), fill=(248, 247, 244, 246))
    draw.text((x + pad_x, y + pad_y - 6), main, font=main_font, fill=(9, 13, 17, 255))
    if small:
        draw.text((x + pad_x, y + pad_y + 62 + gap), small, font=small_font, fill=(9, 13, 17, 255))
    return box_w, box_h


def badge_pair(base, x, bottom, main="4K", second="UHD"):
    """Two boxes like the leading 4K channels: white box (dark text) + white outline box.

    Only call with the true resolution of the uploaded file (4K UHD, not 8K/HDR).
    """
    draw = ImageDraw.Draw(base)
    main_font = font("bold", 62)
    pad_x, pad_y = 24, 16
    main_w = draw.textlength(main, font=main_font)
    box_w = int(main_w + pad_x * 2)
    box_h = 100
    y = bottom - box_h
    draw.rectangle((x, y, x + box_w, y + box_h), fill=(250, 249, 246, 250))
    draw.text((x + pad_x, y + pad_y - 8), main, font=main_font, fill=(8, 12, 16, 255))
    x2 = x + box_w + 14
    if second:
        sec_font = font("bold", 56)
        sec_w = draw.textlength(second, font=sec_font)
        box2_w = int(sec_w + pad_x * 2)
        draw.rectangle((x2, y, x2 + box2_w, y + box_h), outline=(250, 249, 246, 235), width=6)
        draw.text((x2 + pad_x, y + pad_y - 4), second, font=sec_font, fill=(250, 249, 246, 255))
    return box_w


def bold_style(base, args):
    """Reference style: one huge bold sans title and a clean 4K UHD box pair."""
    draw = ImageDraw.Draw(base)
    ivory = (255, 255, 255, 255)
    margin = 56
    if args.title.strip():
        title = args.title.upper()
        max_width = int(W * 0.90)
        size = 200
        while size >= 84:
            tf = font("bold", size)
            lines = wrap(draw, title, tf, max_width)
            line_height = round(size * 1.02)
            widest = max((draw.textlength(ln, font=tf) for ln in lines), default=0)
            if len(lines) <= 2 and widest <= max_width and line_height * len(lines) <= 330:
                break
            size -= 6
        tf = font("bold", size)
        lines = wrap(draw, title, tf, max_width)[:2]
        line_height = round(size * 1.02)
        total = line_height * len(lines)
        y = int(H * 0.52 - total / 2)
        for line in lines:
            width = draw.textlength(line, font=tf)
            # Bold shadow plus a thin dark edge so the word stays clear on bright sky.
            layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
            ld = ImageDraw.Draw(layer)
            for dx, dy in [(-3, 0), (3, 0), (0, -3), (0, 3)]:
                ld.text(((W - width) / 2 + dx, y + dy), line, font=tf, fill=(0, 0, 0, 150))
            ld.text(((W - width) / 2 + 4, y + 7), line, font=tf, fill=(0, 0, 0, 200))
            layer = layer.filter(ImageFilter.GaussianBlur(5))
            base.alpha_composite(layer)
            ImageDraw.Draw(base).text(((W - width) / 2, y), line, font=tf, fill=ivory)
            y += line_height
    if args.subtitle.strip():
        sub_font = font("bold", 34)
        sub = args.subtitle.upper()
        width = draw.textlength(sub, font=sub_font)
        shadow_text(base, ((W - width) / 2, int(H * 0.78)), sub, sub_font, (255, 255, 255, 240), offset=4, blur=6)
    if args.tag.strip():
        main = args.tag.upper()
        second = "UHD" if main == "4K" else ""
        badge_pair(base, margin, H - 52, main, second)
    if args.channel.strip():
        jf = font("bold", 22)
        brand = args.channel.upper()
        tw = sum(draw.textlength(c, font=jf) + 3 for c in brand) - 3
        draw = ImageDraw.Draw(base)
        x = W - margin - tw
        tracked_text(draw, (x, 56), brand, jf, (255, 255, 255, 235), tracking=3)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--video", required=True)
    parser.add_argument("--at", type=float, default=3.0)
    parser.add_argument("--window", type=float, default=0.0, help="Pick the best frame in this many seconds from --at")
    parser.add_argument("--title", required=False, default="")
    parser.add_argument("--subtitle", default="")
    parser.add_argument("--tag", default="")
    parser.add_argument("--channel", default="")
    parser.add_argument("--style", choices=["center", "left", "minimal", "bold"], default="center")
    parser.add_argument("--mood", choices=["vivid", "dark"], default="vivid")
    parser.add_argument("--out", required=True, help="Output path without extension")
    args = parser.parse_args()

    out_base = Path(args.out)
    out_base.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        frame = best_frame(args.video, args.at, args.window, tmp)
    image = grade(cover_crop(frame, W, H), args.mood)
    if args.style == "bold":
        image = ImageEnhance.Color(image).enhance(1.04)
        image = vignette(image, 0.10)
    elif args.style == "minimal":
        image = ImageEnhance.Color(image).enhance(1.04)
        image = vignette(image, 0.12)
    else:
        image = vignette(image, 0.20)
        if args.style == "left":
            image = left_gradient(image)
        else:
            image = bottom_shade(image)
    base = image.convert("RGBA")

    ivory = (250, 247, 240, 255)
    gold = (230, 195, 132, 255)
    soft = (238, 240, 242, 255)
    margin = 62

    if args.style == "bold":
        bold_style(base, args)
    elif args.style == "minimal":
        def tracked_width(d, text, fnt, tr):
            return sum(d.textlength(c, font=fnt) + tr for c in text) - tr if text else 0

        def wrap_tracked(d, text, fnt, tr, max_w):
            lines, cur = [], ""
            for word in text.split():
                test = f"{cur} {word}".strip()
                if tracked_width(d, test, fnt, tr) <= max_w or not cur:
                    cur = test
                else:
                    lines.append(cur)
                    cur = word
            if cur:
                lines.append(cur)
            return lines

        def draw_tracked(x, y, text, fnt, fill, tr, offset=4, blur=8):
            layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
            ld = ImageDraw.Draw(layer)
            cx = x + offset
            for ch in text:
                ld.text((cx, y + offset), ch, font=fnt, fill=(0, 0, 0, 210))
                cx += ld.textlength(ch, font=fnt) + tr
            layer = layer.filter(ImageFilter.GaussianBlur(blur))
            base.alpha_composite(layer)
            d = ImageDraw.Draw(base)
            cx = x
            for ch in text:
                d.text((cx, y), ch, font=fnt, fill=fill)
                cx += d.textlength(ch, font=fnt) + tr

        probe_draw = ImageDraw.Draw(base)
        title_text = args.title.upper()
        max_w = int(W * 0.86)
        size = 146
        while size > 56:
            tf = font("serifreg", size)
            tr = max(4, size // 16)
            lines = wrap_tracked(probe_draw, title_text, tf, tr, max_w)
            if len(lines) <= 3 and max(tracked_width(probe_draw, ln, tf, tr) for ln in lines) <= max_w:
                break
            size -= 6
        tf = font("serifreg", size)
        tr = max(4, size // 16)
        lines = wrap_tracked(probe_draw, title_text, tf, tr, max_w)
        line_height = int(size * 1.12)
        total = line_height * len(lines)
        sub_h = 62 if args.subtitle else 0
        y = int(H * 0.46 - (total + sub_h) / 2)
        for line in lines:
            width = tracked_width(probe_draw, line, tf, tr)
            draw_tracked((W - width) / 2, y, line, tf, ivory, tr, offset=4, blur=9)
            y += line_height
        if args.subtitle:
            sub_font = font("regular", 30)
            sub_tr = 2
            y += 6
            for line in wrap(probe_draw, args.subtitle, sub_font, int(W * 0.80))[:2]:
                width = tracked_width(probe_draw, line, sub_font, sub_tr)
                draw_tracked((W - width) / 2, y, line, sub_font, soft, sub_tr, offset=3, blur=5)
                y += 40
        if args.tag:
            tag_font = font("serifreg", 58)
            tag = args.tag.upper()
            tag_tr = 2
            width = tracked_width(probe_draw, tag, tag_font, tag_tr)
            draw_tracked(W - margin - width, H - 104, tag, tag_font, gold, tag_tr, offset=3, blur=7)
        if args.channel:
            brand_font = font("regular", 19)
            brand = args.channel.upper()
            brand_tr = 5
            draw_tracked(margin, H - 50, brand, brand_font, ivory, brand_tr, offset=2, blur=4)
    elif args.style == "center":
        max_width = int(W * 0.88)
        title_font, lines, line_height, size = fit_font("serif", ImageDraw.Draw(base), args.title, max_width, 330, 210, 96, max_lines=2)
        total_height = line_height * len(lines)
        sub_height = 54 if args.subtitle else 0
        top = int(H * 0.45 - (total_height + sub_height) / 2)
        y = top
        for line in lines:
            width = ImageDraw.Draw(base).textlength(line, font=title_font)
            shadow_text(base, ((W - width) / 2, y), line, title_font, ivory, offset=5, blur=9)
            y += line_height
        if args.subtitle:
            sub_font = font("regular", 30)
            sub_lines = wrap(ImageDraw.Draw(base), args.subtitle, sub_font, int(W * 0.80))[:2]
            y += 8
            for line in sub_lines:
                width = ImageDraw.Draw(base).textlength(line, font=sub_font)
                shadow_text(base, ((W - width) / 2, y), line, sub_font, soft, offset=3, blur=5)
                y += 38
        if args.tag:
            badge(base, margin, 0, args.tag.upper(), "ULTRA HD" if args.tag.upper() == "4K" else "", bottom=H - 104)
        draw = ImageDraw.Draw(base)
        if args.channel:
            brand_font = font("serif", 24)
            brand = args.channel.upper()
            width = sum(draw.textlength(c, font=brand_font) + 2 for c in brand) - 2
            x = (W - width) / 2
            tracked_text(draw, (x, H - 55), brand, brand_font, ivory, tracking=2)
    else:
        draw = ImageDraw.Draw(base)
        if args.channel:
            channel_font = font("bold", 22)
            tracked_text(draw, (margin, 52), args.channel.upper(), channel_font, gold, tracking=5)
            draw.rectangle((margin, 90, margin + 56, 93), fill=gold)
        title_font, lines, line_height, _ = fit_font("serif", draw, args.title, int(W * 0.56), 300, 170, 74, max_lines=3)
        y = 138
        for line in lines:
            shadow_text(base, (margin, y), line, title_font, ivory, offset=4, blur=7)
            y += line_height
        if args.subtitle:
            sub_font = font("regular", 30)
            y += 6
            for line in wrap(ImageDraw.Draw(base), args.subtitle, sub_font, int(W * 0.56))[:2]:
                shadow_text(base, (margin + 2, y), line, sub_font, soft, offset=3, blur=5)
                y += 38
        draw = ImageDraw.Draw(base)
        if args.tag:
            badge(base, W - margin, 52, args.tag.upper(), "ULTRA HD" if args.tag.upper() == "4K" else "", anchor="right")

    image = base.convert("RGB")
    png_path = out_base.with_suffix(".png")
    jpg_path = out_base.with_suffix(".jpg")
    image.save(png_path, "PNG", optimize=True)
    image.save(jpg_path, "JPEG", quality=93, optimize=True, subsampling=0)
    print(f"Thumbnail: {png_path} ({W}x{H}) and {jpg_path}")


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        import traceback
        traceback.print_exc()
        print(f"Thumbnail failed: {error}", file=sys.stderr)
        sys.exit(1)
