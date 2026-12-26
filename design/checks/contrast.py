"""H8. Token pairs from foundations §Colors. No browser or rendered page is needed."""

from .colors import rgba

BODY = 4.5
ICON = 3.0

# Each row is (use, layers from bottom to top, 4.5:1 tokens, 3:1 tokens).
# The resource tracks have an explicit 4.5:1 requirement for low and mid usage.
# Rows with a hover, selection, press or diff background promote text3 to text2.
# The sidebar's remaining text3 uses in the icon column are disclosure arrows, not labels.
# File names and Git letters share win/side with the conversation and sidebar. D uses text3.
# Glass is checked over the resting window. Scrolling content and OS materials need a device.
COLOR_PAIRS = (
    ("sidebar · normal, file panel", "side", "text text2 text3 git-add git-mod", "mark-fg"),
    ("session and task sidebar · hover", "side fill", "text text2", "mark-fg text3"),
    ("session and task sidebar · selected", "side sel", "text text2", "mark-fg text3"),
    ("conversation, file names", "win", "text text2 text3 prose link git-add git-mod", "mark-fg"),
    ("bubbles and inline code", "win fill2", "prose", ""),
    ("code blocks", "win fill", "text text3 syn-keyword syn-string syn-constant syn-comment syn-function", ""),
    ("bottom area", "win glass", "text text2 text3", ""),
    ("menus", "win menu-glass", "text text2 text3", ""),
    ("module pages", "canvas", "text text2 text3", ""),
    ("module pages · hover", "canvas fill", "text text2", ""),
    ("module pages · selected", "canvas sel", "text text2", ""),
    ("iPhone task row · pressed", "surface fill2", "text text2", ""),
    ("cards", "surface", "text text2 text3 err", ""),
    ("cards · hover", "surface fill", "text text2", ""),
    ("cards · selected", "surface sel", "text", "accent"),
    ("primary button", "accent", "on-accent", ""),
    ("file panel · hover", "win fill", "text2 git-add git-mod", ""),
    ("file panel · selected", "win sel", "text text2 git-add git-mod", ""),
    ("resource percentages", "surface", "res-low res-mid", ""),
    ("resource bars", "surface fill2", "res-low res-mid", "err"),
    ("diff · block headings", "win fill fill2", "text2", ""),
    *((f"domain without a logo · tint {n}", f"domain-{n}", f"on-domain-{n}", "") for n in range(1, 7)),
    # Conversation, editor popover and native diff block have different backdrops.
    *((f"diff · {label}", f"{base} {ink}-bg", "text text2", ink)
      for base in ("win", "surface", "win fill")
      for label, ink in (("added", "diff-add"), ("deleted", "diff-del"))),
)

TERMINAL_PAIRS = (
    ("terminal", "background", "foreground", ""),
    ("terminal selection", "background selectionBackground", "foreground", ""),
)


def over(foreground, background):
    """Source-over in sRGB on an opaque backdrop, keeping fractional channels between layers."""
    alpha = foreground[3]
    return tuple(f * alpha + b * (1 - alpha) for f, b in zip(foreground, background))


def luminance(rgb):
    # Match the final 8-bit pixels in quality.ROW_CONTRAST. Never round the ratio for comparison.
    def linear(channel):
        s = int(channel + 0.5) / 255
        return s / 12.92 if s <= 0.04045 else ((s + 0.055) / 1.055) ** 2.4

    return sum(linear(c) * weight for c, weight in zip(rgb, (0.2126, 0.7152, 0.0722)))


def ratio(foreground, background):
    low, high = sorted((luminance(over(foreground, background)), luminance(background)))
    return (high + 0.05) / (low + 0.05)


def palette_issues(values, pairs, complete):
    # The lint fixtures and explicitly supplied fragments may contain only a subset of the tokens.
    required, bases = set(), set()
    for _, stack, text, icons in pairs:
        required.update(f"{stack} {text} {icons}".split())
        bases.add(stack.split()[0])
    palette = {}
    for name in sorted(required):
        if name not in values and not complete:
            continue
        color = rgba(values.get(name))
        if color is None:
            yield name, "missing color or unparsable value"
        elif name in bases and color[3] != 1:
            yield name, "cannot determine the color beneath a translucent background"
        else:
            palette[name] = color

    for use, stack, text, icons in pairs:
        base, *layers = stack.split()
        if base not in palette or any(layer not in palette for layer in layers):
            continue
        background = palette[base][:3]
        for layer in layers:
            background = over(palette[layer], background)
        for names, threshold in ((text, BODY), (icons, ICON)):
            for name in names.split():
                if name not in palette:
                    continue
                actual = ratio(palette[name], background)
                if actual < threshold:
                    layers_label = " + ".join(stack.split())
                    yield name, f"{use}, background {layers_label}, composite contrast {actual:.4f}:1 < {threshold:g}:1"


def contrast_issues(data, *, complete):
    for section, pairs in (("color", COLOR_PAIRS), ("terminal", TERMINAL_PAIRS)):
        group = data.get(section, {})
        for theme in ("light", "dark"):
            if not complete and isinstance(group, dict) and theme not in group:
                continue
            values = group.get(theme) if isinstance(group, dict) else None
            if not isinstance(values, dict):
                yield section, theme, theme, f"{section}.{theme} is missing its theme color table"
                continue
            for key, message in palette_issues(values, pairs, complete):
                yield section, theme, key, f"{section}.{theme}.{key} ({message}, foundations §Colors)"
