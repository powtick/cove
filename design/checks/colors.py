"""Shared CSS colors for hue (H12) and composited contrast (H8)."""
import re


def hex_rgb(h):
    h = h.lstrip("#")
    if h.lower().startswith("0x"):
        h = h[2:]
    if len(h) in (3, 4):
        return tuple(int(c * 2, 16) for c in h[:3])
    if len(h) in (6, 8):
        return tuple(int(h[k:k + 2], 16) for k in (0, 2, 4))
    return None


def css_color_rgb(lit):
    """Decode the RGB channels used by the hue check, independent of opacity."""
    if lit.startswith("#"):
        return hex_rgb(lit)
    nums = re.findall(r"-?\d*\.?\d+%?", lit.split("(", 1)[1])
    if len(nums) < 3:
        return None
    if lit.lower().startswith("rgb"):
        return tuple(float(n[:-1]) * 2.55 if n.endswith("%") else float(n) for n in nums[:3])
    h, sat, l = float(nums[0].rstrip("%")), float(nums[1].rstrip("%")) / 100, float(nums[2].rstrip("%")) / 100
    c = (1 - abs(2 * l - 1)) * sat
    x = c * (1 - abs((h / 60) % 2 - 1))
    m = l - c / 2
    r, g, b = [(c, x, 0), (x, c, 0), (0, c, x), (0, x, c), (x, 0, c), (c, 0, x)][int(h % 360 // 60)]
    return ((r + m) * 255, (g + m) * 255, (b + m) * 255)


CSS_COLOR_LIT = re.compile(r"#[0-9A-Fa-f]{3,8}\b(?![-\w])|\b(?:rgba?|hsla?)\([^)]*\)")


def rgba(value):
    """Token colors have 8-bit sRGB channels and a separate, unrounded opacity."""
    if not isinstance(value, str) or not CSS_COLOR_LIT.fullmatch(value):
        return None
    rgb = css_color_rgb(value)
    if rgb is None or not all(0 <= n <= 255 for n in rgb):
        return None
    alpha = 1.0
    if value.startswith("#"):
        if len(value) == 5:
            alpha = int(value[-1], 16) / 15
        elif len(value) == 9:
            alpha = int(value[-2:], 16) / 255
    else:
        parts = re.split(r"[,\s/]+", value.split("(", 1)[1][:-1].strip())
        if len(parts) not in (3, 4) or not all(re.fullmatch(r"\d*\.?\d+%?", p) for p in parts):
            return None
        if len(parts) == 4:
            alpha = float(parts[3].rstrip("%")) / (100 if parts[3].endswith("%") else 1)
    return (*rgb, alpha) if 0 <= alpha <= 1 else None
