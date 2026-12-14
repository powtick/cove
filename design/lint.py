#!/usr/bin/env python3
"""Automatic checks for Cove's design rules.

Usage:
  python3 design/lint.py [path ...]   with no arguments checks the desktop (desktop/src/),
                                      the shared design tokens (design/tokens/tokens.json), the string tables
                                      (design/strings/) and every .swift in the repository
  python3 design/lint.py --self-test  self-tests against the positive and negative samples in design/lint-tests/
Exit code is 1 on errors.

Only the rules below are checked (verification.md §Automatic checks). Anything unlisted (hit zones, real-screen
materials, key handling, truncation, actual layout) is outside its scope; a green run doesn't mean those comply.

  H5 colors, type and spacing use design tokens only
     Swift: raw colors (Color(red:…), hex, colorLiteral, UIColor/NSColor(red:…)), system colors (.blue etc., across
            lines too; wrappers like .systemBlue, UIColor.systemRed, Color(uiColor: .systemBlue) count), hard-coded
            type sizes (.system(size:), Font.custom). Palette/theme files excepted.
            Spacing and corner radius written as numbers: warning.
     CSS / HTML: raw colors (#hex, rgb(), hsl() etc.). Only token definitions in :root, [data-theme…], html and
            @theme may write them (the generated tokens.css is like this); a component rule's own --x:#… is a raw color too.
     TS / TSX / JS: raw colors; numbers in Tailwind arbitrary values (w-[260px], text-[13px], bg-[#fff]);
            spacing in fractional steps (p-0.5, gap-1.5: --spacing is 8, spacing in multiples of 8).
  H6 motion
     ease-in (ease-in-out doesn't count).
     Every custom animation must be registered: Swift has // motion: <event>, CSS / HTML has /* motion: <event> */,
     TS / TSX / JS has // motion: <event> or {/* motion: <event> */} (same or previous line).
     CSS shorthands (transition / animation) and long hands (-property / -duration / -name) are checked alike;
     scripts check Tailwind's transition* and animate-* classes and style's transition / animation.
     The event must be in motion.md's list; an event with duration 0 there may not animate;
     an event with duration “System” may not add its own animation in Swift.
     Ways of turning animation off (.animation(nil…), withAnimation(nil), across lines too; transition / animation: none,
     transition-none, animate-none) need no registration.
     Durations must be variables: var(--duration-*) in CSS, no numbers like duration-150 in Tailwind.
  H8 design token composite contrast: both themes, including the sidebar's normal, hover and selected states.
     Text at least 4.5:1, icons at least 3:1. The exact pairs are in checks/contrast.py.
  H9 copy
     toast (never: results are written in place), exclamation marks (HTML text and string tables, apple.json included), emoji.
  H12 green only on semantic colors meaning success, passed, added (hue 70°–185° or channel spread ≥ 3 both count, grey with green in it too)
     CSS / HTML / scripts: every color value, token definitions included. Semantic color tokens (--ok*, --add*, --diff-*, --syn-*, the file panel's git marks --git-*, terminal --t-*), the three resource usage tokens (--res-*),
     the system color tokens (--system-*, the switches' colors) and lint:frame lines (system shell simulation) excepted.
     System colors only on switches: a CSS rule whose selector lacks switch / toggle, or a script line lacking switch, using
     var(--color-system-*) / var(--system-*) or a class like bg-system-* is an error (the line defining the variable doesn't count).
     tokens.json: every color value is checked; colors whose names start with ok, add, diff, syn, git, res or system and the term / terminal groups excepted.
     Swift: .green / .mint / .systemGreen / .systemMint, and green-hued hex and Color(red:green:blue:) in any file.
            ANSIColors.swift and TerminalPalette.swift excepted; lines in Theme / Palette files defining ok*, success*, add*, diff*, syn*, git*, res* excepted.
     Swift checks string literals in Text / Button / Label and similar initializers (optionally with verbatim:, possibly across lines).
     Swift's // and /* */ comments are stripped before checking.
  H13 no hints (no extra explanatory text; improve the layout and interaction instead)
     Composers write no placeholder. Only the search field's “Search” (the control's name, t("search")) may.
     HTML / scripts: placeholder (attribute, JSX prop, el.placeholder = …).
     Swift: TextField / SecureField's title string (it is the placeholder), prompt: Text("…"). Use .accessibilityLabel for screen-reader names.
  H14 interface text is never hard-coded Chinese (multilingual from day one)
     CSS / HTML / scripts: any Chinese left after stripping comments is an error. Interface text goes in design/strings/zh.json and en.json, read with t("key").
     Swift: Chinese in a string literal is an error (the development language is English; Chinese goes into design/strings/, then the String Catalog is generated). Comments don't count.
  H15 the Chinese and English string tables match
     design/strings/zh.json and en.json have one-to-one keys; a literal key in a script's t("key") must be in zh.json.
  H16 type sizes come in few steps (after the ChatGPT app, foundations §Type)
     tokens.json's type group: each role's desktop must be one of scale.desktop (four steps plus monospaced), touch one of
     scale.touch's iOS text styles; every large size under dynamic must write all of scale.touch's styles.
     Desktop code (under desktop/, .tsx / .ts) uses only desktop role type classes (text-caption and the like), not Tailwind's own
     text-sm, text-[…], text-(--…) or old role names; CSS font-size uses only desktop role variables
     var(--text-…) (inherit is fine). System shell simulation writes lint:frame.
  H17 consistent wording (foundations §Copy)
     The string tables (design/strings/'s zh.json, en.json) and the String Catalog (.xcstrings keys and every language's value)
     never use retired words: a physical device is 「设备」/ device, not 「机器」/ machine. {placeholders} and %@ don't count.
     The retired words all live in RETIRED_WORDS; adding one only changes it there. The Chinese tables are also checked against TABLE_WORDS: roles write
     「中枢」「节点」, not hub, node; resources write 「硬盘」, not 「磁盘」 (the String Catalog is checked again when the SwiftUI side lands).
  H18 product wording, not colloquial (foundations §Copy; governs copy like H13)
     The string tables (design/strings/zh.json and apple.json's Chinese) never use colloquial words: 谁能, 多久, 在跑, 要…才能, 搞, 咋, 啥, 一下, 上次用的,
     连不上, 改名, 没了, 直装, and a whole text that is just 谁. Write a written-form noun or verb-object phrase (「使用权限」「每日备份保留」
     「运行中」「重命名」「需重新配对」). Session state names count too: never 「需要你」「做完未看」「工作中」, always 「待处理」
     「待查看」「运行中」; 「等你」 and 「做完」 are reported only as state names (「等你处理」「等你回答」「…等你或出错」,
     the whole text being 「做完」), ordinary sayings like 「一步做完」 aren't. The word list lives only in COLLOQUIAL; adding one only changes it there.
  H19 thinking effort is written as the agent's raw value (components §7 “model · effort”)
     The string tables never contain an efforts group (a Chinese or English mapping of efforts): low, medium, high, xhigh, max are shown as they are, not looked up.

  H20 Swift localization calls' literal lookup keys must be registered in design/strings/apple.json.
     Checks Text, Label, Button, String(localized:), NSLocalizedString, navigationTitle, accessibilityLabel.
     Interpolations match %@; only the forms listed in checks/swift_strings.py's UNTRANSLATED are exempt.

Single-line exemption: write on this or the previous line
  Swift:       // design-lint: allow <rule> <reason>
  CSS / HTML:  /* lint:<category> <reason> */   (frame for the dev panel's frame and system shell simulation, a11y for system settings substitutes)
  scripts:     // lint:<category> <reason>      (as above)
"""
import json
import os
import re
import sys
from pathlib import Path

from checks.colors import CSS_COLOR_LIT, css_color_rgb, hex_rgb
from checks.contrast import contrast_issues
from checks.swift_strings import UNTRANSLATED, lookup_index, lookup_keys

ROOT = Path(__file__).resolve().parent.parent
MOTION_MD = ROOT / "design" / "motion.md"
TESTS = ROOT / "design" / "lint-tests"
TOKENS_JSON = ROOT / "design" / "tokens" / "tokens.json"
DESKTOP_SRC = ROOT / "desktop" / "src"
STRINGS = {"dir": ROOT / "design" / "strings"}

SWIFT_DEFINE_OK = re.compile(r"(Theme|Palette|ANSIColors|TerminalPalette|BrandMark|AppIcon)\.swift$")
SKIP_DIRS = {".git", "abp", "vendor", ".build", "DerivedData", "node_modules", "Pods", ".swiftpm", "lint-tests", "dist", "out"}
SCRIPT_SUFFIXES = {".js", ".mjs", ".ts", ".tsx", ".jsx"}
WEB_SUFFIXES = {".html", ".css"} | SCRIPT_SUFFIXES
GREEN_HUE = (70, 185)
TERM_PALETTE = re.compile(r"(ANSIColors|TerminalPalette)\.swift$")


def is_green(r, g, b):
    """0–255 rgb: not grey (channel spread ≥ 3) with a hue in the green range."""
    mx, mn = max(r, g, b), min(r, g, b)
    if mx - mn < 3:
        return False
    d = mx - mn
    if mx == r:
        h = ((g - b) / d) % 6
    elif mx == g:
        h = (b - r) / d + 2
    else:
        h = (r - g) / d + 4
    h = (h * 60 + 360) % 360
    return GREEN_HUE[0] <= h <= GREEN_HUE[1]


SEMANTIC_TOKEN = re.compile(r"--(?:t|ok|add|diff|syn|git|res|system)(?=[-\s:])[\w-]*\s*:[^;{}]*")
SW_SEMANTIC_DEF = re.compile(r"\b(?:ok|success|add|added|diff|syn|git(?=[A-Z_])|res)\w*\s*[:=]")
SEMANTIC_KEY = re.compile(r"^(?:ok|add|diff|syn|git|res|system)(?:$|[-_A-Z])")
SW_GREEN_NAME = re.compile(r"\.(?:green|mint)\b|\bsystem(?:Green|Mint)\b")
SW_HEX = re.compile(r"(?:#|0x)[0-9A-Fa-f]{6}\b")
SW_RGB = re.compile(r"red:\s*([\d.]+)\s*(/\s*255(?:\.0)?)?\s*,\s*green:\s*([\d.]+)\s*(/\s*255(?:\.0)?)?\s*,\s*blue:\s*([\d.]+)")


EMOJI = re.compile("[\U0001F000-\U0001FAFF️✅❌✨⚠❗⏺⭐]")


def motion_table():
    """motion.md list: event name → its duration cell."""
    rows = {}
    if not MOTION_MD.exists():
        return rows
    in_table = False
    for line in MOTION_MD.read_text(encoding="utf-8").splitlines():
        if line.startswith("| Event"):
            in_table = True
            continue
        if in_table:
            if not line.startswith("|"):
                in_table = False
                continue
            cells = [c.strip() for c in line.strip().strip("|").split("|")]
            if cells and cells[0] and not set(cells[0]) <= {"-", " "}:
                rows[cells[0]] = cells[3] if len(cells) > 3 else ""
    return rows


MOTION = motion_table()


class Report:
    def __init__(self):
        self.items = []

    def add(self, level, path, lineno, rule, msg):
        self.items.append((level, str(path), lineno, rule, msg))

    def errors(self, path=None):
        return [i for i in self.items if i[0] == "error" and (path is None or i[1] == str(path))]

    def print(self):
        for level, path, lineno, rule, msg in self.items:
            print(f"{path}:{lineno}: {level} {rule} {msg}")
        errs = len(self.errors())
        print(f"\n{errs} error, {len(self.items) - errs} warning")
        return errs


def near(lines, i, pattern):
    """The marker on this or the previous line."""
    for j in (i, i - 1):
        if j >= 0:
            m = re.search(pattern, lines[j])
            if m:
                return m
    return None


def check_motion(rep, path, lines, i, comment_re, swift):
    m = near(lines, i, comment_re)
    if not m:
        rep.add("error", path, i + 1, "H6", "unregistered custom animation: write motion: <an event name from motion.md's list> on this or the previous line")
        return
    name = m.group(1).strip()
    if name not in MOTION:
        rep.add("error", path, i + 1, "H6", f"motion: “{name}” is not in motion.md's list")
        return
    dur = MOTION[name]
    if dur.startswith("0"):
        rep.add("error", path, i + 1, "H6", f"“{name}” has duration 0 in the list and may not animate")
    elif swift and dur.startswith("System"):
        rep.add("error", path, i + 1, "H6", f"“{name}” belongs to the system; don't add your own animation")


# ---------------- Swift ----------------
SW_RAW_COLOR = re.compile(r"\b(Color|UIColor|NSColor)\s*\(\s*(red|hue|white|hex|#colorLiteral|\.sRGB|\.displayP3)\b")
SW_NAMED_COLOR = re.compile(
    r"(\bColor\s*\.\s*|(?:foregroundStyle|foregroundColor|tint|background|fill|stroke|accentColor)\s*\(\s*\.?)"
    r"(red|orange|yellow|green|mint|teal|cyan|blue|indigo|purple|pink|brown)\b",
    re.S,
)
SW_SYSTEM_COLOR = re.compile(
    r"\.\s*system(Red|Orange|Yellow|Green|Mint|Teal|Cyan|Blue|Indigo|Purple|Pink|Brown)\b"
)
SW_FIXED_FONT = re.compile(r"\.system\s*\(\s*size\s*:|Font\s*\.\s*custom\s*\(|\.custom\s*\(\s*\"")
SW_EASE_IN = re.compile(r"\.easeIn\b(?!Out)")
SW_ANIM = re.compile(r"\bwithAnimation\b|\.animation\s*\(|\.transition\s*\(|matchedGeometryEffect|\.contentTransition\s*\(|\.phaseAnimator|\.keyframeAnimator")
SW_ANIM_OFF = re.compile(r"\.animation\s*\(\s*nil\b|withAnimation\s*\(\s*nil\b|\.transaction\s*\{[^}]*animation\s*=\s*nil")
SW_TOAST = re.compile(r"toast", re.I)
SW_LITERAL_SPACING = re.compile(r"(\.padding\s*\(\s*(?:\.[a-zA-Z]+\s*,\s*)?|spacing\s*:\s*|cornerRadius\s*:\s*)(\d+(?:\.\d+)?)\b")
SW_UI_STRING = re.compile(
    r"\b(Text|Label|Button|Toggle|Section|Menu|Picker|TextField|Link|navigationTitle|help|alert|confirmationDialog|LocalizedStringKey)"
    r"\s*\(\s*(?:verbatim\s*:\s*)?\"((?:[^\"\\\n]|\\.)*)\""
)


def strip_swift_comments(text):
    """Replace // and /* */ (nestable) comments with spaces, keeping newlines and string contents."""
    out, i, n = [], 0, len(text)
    depth, in_str, triple = 0, False, False
    while i < n:
        c = text[i]
        if depth:
            if text.startswith("/*", i):
                depth += 1; out.append("  "); i += 2; continue
            if text.startswith("*/", i):
                depth -= 1; out.append("  "); i += 2; continue
            out.append("\n" if c == "\n" else " "); i += 1; continue
        if in_str:
            if c == "\\" and i + 1 < n:
                out.append(text[i:i + 2]); i += 2; continue
            if triple and text.startswith('"""', i):
                in_str = triple = False; out.append('"""'); i += 3; continue
            if not triple and (c == '"' or c == "\n"):
                in_str = False
            out.append(c); i += 1; continue
        if text.startswith('"""', i):
            in_str = triple = True; out.append('"""'); i += 3; continue
        if c == '"':
            in_str = True; out.append(c); i += 1; continue
        if text.startswith("//", i):
            j = text.find("\n", i)
            j = n if j < 0 else j
            out.append(" " * (j - i)); i = j; continue
        if text.startswith("/*", i):
            depth = 1; out.append("  "); i += 2; continue
        out.append(c); i += 1
    return "".join(out)


def lint_swift(path, rep, apple_keys):
    text = path.read_text(encoding="utf-8", errors="replace")
    lines = text.split("\n")
    define_ok = bool(SWIFT_DEFINE_OK.search(path.name))
    code = strip_swift_comments(text)
    code_lines = code.split("\n")

    def allowed(i, rule):
        m = near(lines, i, r"design-lint:\s*allow\s+(\S+)")
        return bool(m and rule in m.group(1))

    def lineno(offset):
        return code.count("\n", 0, offset)

    if not define_ok:
        seen = set()
        for rx, msg in ((SW_RAW_COLOR, "raw color: use an Asset Catalog color name (foundations.md §Colors)"),
                        (SW_NAMED_COLOR, "system color: use an Asset Catalog color name (foundations.md §Colors)"),
                        (SW_SYSTEM_COLOR, "system color: use an Asset Catalog color name (foundations.md §Colors)"),
                        (SW_FIXED_FONT, "hard-coded type size or custom font: use a Theme type role (foundations.md §Type)")):
            for m in rx.finditer(code):
                i = lineno(m.end() - 1)
                if (i, msg) in seen or allowed(i, "H5"):
                    continue
                seen.add((i, msg))
                rep.add("error", path, i + 1, "H5", msg)

    for i, c in enumerate(code_lines):
        if not define_ok and not allowed(i, "H5"):
            for m in SW_LITERAL_SPACING.finditer(c):
                if float(m.group(2)) != 0:
                    rep.add("warning", path, i + 1, "H5", f"spacing/radius written as a number {m.group(2)}: use a Theme name")
        if SW_EASE_IN.search(c) and not allowed(i, "H6"):
            rep.add("error", path, i + 1, "H6", "no ease-in: entering and leaving use .smooth or .easeOut (motion.md rule 3)")
        if SW_TOAST.search(c) and not allowed(i, "H9"):
            rep.add("error", path, i + 1, "H9", "no toast: results are written in place (foundations.md §Copy)")

    if not TERM_PALETTE.search(path.name):
        for i, c in enumerate(code_lines):
            if allowed(i, "H12") or (define_ok and SW_SEMANTIC_DEF.search(c)):
                continue
            hits = [m.group(0) for m in SW_GREEN_NAME.finditer(c)]
            hits += [m.group(0) for m in SW_HEX.finditer(c) if is_green(*hex_rgb(m.group(0)))]
            for m in SW_RGB.finditer(c):
                r, g, b = (float(m.group(k)) for k in (1, 3, 5))
                k = 1 if m.group(2) or max(r, g, b) > 1 else 255
                if is_green(r * k, g * k, b * k):
                    hits.append(m.group(0))
            for h in hits:
                rep.add("error", path, i + 1, "H12", f"green {h}: green is only defined in Theme / Palette as the semantic colors for success, passed and added (foundations.md §Colors)")

    for i, c in enumerate(code_lines):
        if allowed(i, "H13"):
            continue
        for m in SW_PLACEHOLDER.finditer(c):
            v = m.group(1) if m.group(1) is not None else m.group(2)
            if v and not PLACEHOLDER_OK.fullmatch(v):
                rep.add("error", path, i + 1, "H13", H13_MSG.format(v))

    anim_lines = set()
    for m in SW_ANIM.finditer(code):
        i = lineno(m.start())
        if SW_ANIM_OFF.match(code, m.start()) or i in anim_lines or allowed(i, "H6"):
            continue
        anim_lines.add(i)
        check_motion(rep, path, lines, i, r"//\s*motion:\s*(.+?)\s*$", swift=True)

    for m in SW_UI_STRING.finditer(code):
        t, i = m.group(2), lineno(m.start(2))
        if allowed(i, "H9"):
            continue
        if "!" in t or "！" in t:
            rep.add("error", path, i + 1, "H9", f"exclamation mark in interface text: “{t}”")
        if EMOJI.search(t):
            rep.add("error", path, i + 1, "H9", f"emoji in interface text: “{t}”")

    check_i18n_swift(path, code, apple_keys, rep, allowed)


# ---------------- languages (H14 / H15 / H20) ----------------
CJK = re.compile(r"[\u3000-\u303f\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]")
H14_WEB_MSG = "interface text written in code: put it in design/strings/zh.json and en.json and read it with t(\"key\") (foundations.md §Languages)"
H14_SW_MSG = "interface text written as a Chinese literal. Write an English key, put the Chinese in design/strings/, then generate the String Catalog (foundations.md §Languages)"
SW_STRING = re.compile(r'"""(?:.|\n)*?"""|"(?:[^"\\\n]|\\.)*"')


def js_skip_str(t, i):
    """t[i] is a quote: return the position after the string ends (following ${…} inside template strings)."""
    q, j, n = t[i], i + 1, len(t)
    while j < n:
        if t[j] == "\\":
            j += 2; continue
        if q == "`" and t.startswith("${", j):
            j = js_skip_expr(t, j + 2); continue
        if t[j] == q:
            return j + 1
        if q != "`" and t[j] == "\n":
            return j
        j += 1
    return n


def js_regex_at(t, i):
    """t[i] is / and not a comment: when what is before it (skipping whitespace) is an operator or an opening bracket, it opens a regex literal. Returns the position after the regex ends, None otherwise."""
    k = i - 1
    while k >= 0 and t[k] in " \t":
        k -= 1
    if k >= 0 and t[k] not in "(,=:[!&|?{};+-*%<>~^\n":
        return None
    j, n, cls = i + 1, len(t), False
    while j < n and t[j] != "\n":
        if t[j] == "\\":
            j += 2; continue
        if t[j] == "[":
            cls = True
        elif t[j] == "]":
            cls = False
        elif t[j] == "/" and not cls:
            j += 1
            while j < n and t[j].isalpha():
                j += 1
            return j
        j += 1
    return None


def js_skip_expr(t, j):
    depth, n = 1, len(t)
    while j < n:
        c = t[j]
        if c in "\"'`":
            j = js_skip_str(t, j); continue
        # A comment inside ${…} (a JSDoc cast): skipped whole, so its closing */ is not taken for a regex.
        if t.startswith("//", j):
            k = t.find("\n", j); j = n if k < 0 else k; continue
        if t.startswith("/*", j):
            k = t.find("*/", j + 2); j = n if k < 0 else k + 2; continue
        if c == "/":
            e = js_regex_at(t, j)
            if e:
                j = e; continue
        if c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                return j + 1
        j += 1
    return n


def strip_js_comments(t):
    """Replace // and /* */ comments with spaces, same length and newlines; strings (template strings included) kept as is. Regex literals aren not recognized, costing at most one line."""
    out, i, n = [], 0, len(t)
    while i < n:
        c = t[i]
        if c in "\"'`":
            j = js_skip_str(t, i); out.append(t[i:j]); i = j; continue
        if t.startswith("//", i):
            j = t.find("\n", i); j = n if j < 0 else j
            out.append(" " * (j - i)); i = j; continue
        if t.startswith("/*", i):
            j = t.find("*/", i + 2); j = n if j < 0 else j + 2
            out.append("".join("\n" if ch == "\n" else " " for ch in t[i:j])); i = j; continue
        if c == "/":
            e = js_regex_at(t, i)
            if e:
                out.append(t[i:e]); i = e; continue
        out.append(c); i += 1
    return "".join(out)


def check_i18n_swift(path, code, apple_keys, rep, allowed):
    for m in SW_STRING.finditer(code):
        if CJK.search(m.group(0)):
            i = code.count("\n", 0, m.start())
            if not allowed(i, "H14"):
                rep.add("error", path, i + 1, "H14", H14_SW_MSG)

    if apple_keys:
        exact, interpolated = apple_keys
        for offset, key, has_args in lookup_keys(code):
            if key in UNTRANSLATED or key in (interpolated if has_args else exact):
                continue
            line = code.count("\n", 0, offset) + 1
            rep.add("error", path, line, "H20", f"Swift lookup key “{key}” is not registered in design/strings/apple.json")


# ---------------- CSS / HTML / scripts (desktop) ----------------
HTML_COLOR = re.compile(r"#[0-9A-Fa-f]{3,8}\b(?![-\w])|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(")
HTML_TOKEN_DEF = re.compile(r"--[\w-]+\s*:[^;{}]*;?")
EASE_IN = re.compile(r"\bease-in\b(?!-out)")
HTML_ANIM = re.compile(r"(?<![-\w])(?:transition|animation)(?:-property|-duration|-name)?\s*:(?!\s*none\s*[;}\"'!]|\s*none\s*$)")
HTML_BARE_TIME = re.compile(r"(?<![\w.-])\d*\.?\d+m?s\b")
THEME_SCOPE = re.compile(r":root|\[data-theme|^html\b|^@theme\b")
TOAST = re.compile(r"toast", re.I)
HTML_BANG = re.compile(r"(?<=[一-鿿A-Za-z0-9）)])!(?=[\s\"'`<]|$)|！")
CSS_MOTION = r"/\*\s*motion:\s*([^*]+?)\s*\*/"
SCRIPT_MOTION = r"(?://|/\*)\s*motion:\s*([^*\n]+?)\s*(?:\*/|$)"

PLACEHOLDER_OK = re.compile(r"搜索|Search|(?:\$\{)?t\(\s*[\"']search[\"']\s*\)\}?")
HTML_PLACEHOLDER = re.compile(r"""placeholder\s*=\s*(["'])((?:\$\{[^}]*\}|(?!\1).)*)\1""")
SCRIPT_PLACEHOLDER = re.compile(r"""placeholder\s*[=:]\s*(?:\{([^}\n]*)\}|"([^"\n]*)"|'([^'\n]*)'|`([^`\n]*)`|([\w$.]+\([^)\n]*\)))""")
SW_PLACEHOLDER = re.compile(r'\b(?:TextField|SecureField)\s*\(\s*"([^"]*)"|\bprompt:\s*Text\s*\(\s*"([^"]*)"')
H13_MSG = "the composer writes a placeholder hint “{}”: no hints, improve the interaction instead; screen-reader names use aria-label / .accessibilityLabel (foundations.md §Copy)"

T_CALL = re.compile(r"(?<![\w$.])t\(\s*[\"']([\w.-]+)[\"']\s*[,)]")
SCRIPT_STRING = re.compile(r"\"(?:[^\"\\\n]|\\.)*\"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`")
TW_PREFIX = r"(?<![\w\-\[(])(?:[\w\-\[\]&@*:]+:)?"
TW_ARBITRARY = re.compile(TW_PREFIX + r"-?[a-z][\w-]*-\[[^\]\s]*\d[^\]\s]*\]")
TW_PROPERTY = re.compile(r"(?<![\w-])\[--?[\w-]+:[^\]\s]*\d[^\]\s]*\]")
TW_HALF_SPACING = re.compile(
    TW_PREFIX + r"-?(?:p[xytrblse]?|m[xytrblse]?|gap(?:-[xy])?|space-[xy]|inset(?:-[xy])?|top|right|bottom|left|start|end)-\d*\.\d+(?![\w.])"
)
TW_ANIM = re.compile(TW_PREFIX + r"(?:transition(?:-(?:all|colors|opacity|shadow|transform|discrete))?|animate-(?!none\b)[\w-]+)(?![\w-])")
TW_DURATION = re.compile(TW_PREFIX + r"(?:duration|delay)-\d+(?![\w-])")
STYLE_ANIM = re.compile(
    r"\b(?:transition|animation)(?:Property|Duration|Name)?\s*:(?!\s*[\"'`]?none\b)(?=\s*[\"'`\w(])"
    r"|\.style\.(?:transition|animation)\w*\s*=(?!=)(?!\s*[\"'`]none\b)"
    r"|setProperty\(\s*[\"'](?:transition|animation)[\w-]*[\"']\s*,(?!\s*[\"'`]none\b)"
)


def css_regions(path, text):
    if path.suffix == ".css":
        return [(0, len(text))]
    return [m.span(1) for m in re.finditer(r"<style[^>]*>(.*?)</style>", text, re.S | re.I)]


def theme_token_spans(path, text):
    """:root / [data-theme…] / html / @theme token definition spans (color values may be written here)."""
    spans = []
    for a, b in css_regions(path, text):
        stack, buf, i = [], [], a
        while i < b:
            if text.startswith("/*", i):
                j = text.find("*/", i + 2)
                i = b if j < 0 else j + 2
                continue
            c = text[i]
            if c in "\"'":
                j = text.find(c, i + 1)
                j = b if j < 0 else j + 1
                buf.append(text[i:j]); i = j
                continue
            if c == "{":
                stack.append("".join(buf).strip()); buf = []
            elif c == "}":
                if stack:
                    stack.pop()
                buf = []
            elif c == ";":
                buf = []
            else:
                if c == "-" and text.startswith("--", i):
                    m = HTML_TOKEN_DEF.match(text, i)
                    rules = [s for s in stack if not s.startswith("@") or s.startswith("@theme")]
                    if m and rules and THEME_SCOPE.search(rules[-1]):
                        spans.append(m.span())
                        i = m.end() - (1 if text[m.end() - 1] == ";" else 0)
                        buf = []
                        continue
                buf.append(c)
            i += 1
    return spans


def blank_text(s):
    return "".join("\n" if c == "\n" else " " for c in s)


def strip_css_comments(text):
    return re.sub(r"/\*.*?\*/", lambda m: blank_text(m.group(0)), text, flags=re.S)


def web_code_view(path, text):
    """Strip comments (HTML, CSS, scripts) keeping length and newlines."""
    if path.suffix == ".css":
        return strip_css_comments(text)
    if path.suffix in SCRIPT_SUFFIXES:
        return strip_js_comments(text)
    buf = list(text)

    def put(a, s):
        buf[a:a + len(s)] = list(s)
    for m in re.finditer(r"<!--.*?-->", text, re.S):
        put(m.start(), blank_text(m.group(0)))
    for m in re.finditer(r"<style[^>]*>(.*?)</style>", text, re.S | re.I):
        put(m.start(1), strip_css_comments(m.group(1)))
    for m in re.finditer(r"<script[^>]*>(.*?)</script>", text, re.S | re.I):
        put(m.start(1), strip_js_comments(m.group(1)))
    return "".join(buf)


CSS_RULE = re.compile(r"([^{};]*)\{([^{}]*)\}")
SYSTEM_USE = re.compile(r"var\(--(?:color-)?system-[\w-]+\)")
TW_SYSTEM = re.compile(r"(?<![\w-])(?:[\w-]+:)*(?:bg|text|fill|stroke|border|ring|inset-ring|outline|accent|caret|decoration|shadow|from|via|to)-system-[\w-]+")
SYSTEM_MSG = "system color {} goes only on switches (foundations.md §Colors “Switches follow the system”): check marks, focus rings and buttons use neutral colors"


def check_system_css(rep, path, code_text):
    """H12: system colors in CSS appear only in switch rules; defining a variable (--x: var(--system-…)) doesn not count."""
    for m in CSS_RULE.finditer(code_text):
        selector, body = m.group(1), m.group(2)
        if re.search(r"switch|toggle", selector, re.I):
            continue
        for d in body.split(";"):
            prop, _, value = d.partition(":")
            if prop.strip().startswith("--"):
                continue
            u = SYSTEM_USE.search(value)
            if u:
                at = m.start(2) + body.index(d) + d.index(u.group(0))
                rep.add("error", path, code_text.count("\n", 0, at) + 1, "H12", SYSTEM_MSG.format(u.group(0)))


def check_system_script(rep, path, code, i):
    """H12: a system color class or var(--system-…) in a script goes only on the line writing a switch."""
    if re.search(r"switch", code, re.I):
        return
    for m in list(TW_SYSTEM.finditer(code)) + list(SYSTEM_USE.finditer(code)):
        rep.add("error", path, i + 1, "H12", SYSTEM_MSG.format(m.group(0)))


def check_green_line(rep, path, code, raw, i):
    if "lint:frame" in raw:
        return
    skip = [m.span() for m in SEMANTIC_TOKEN.finditer(code)]
    for m in CSS_COLOR_LIT.finditer(code):
        if any(a <= m.start() < b for a, b in skip):
            continue
        rgb = css_color_rgb(m.group(0))
        if rgb and is_green(*rgb):
            rep.add("error", path, i + 1, "H12", f"green {m.group(0)}: green goes only in the semantic colors for success, passed and added (--ok*, --add*, --diff-*, --git-*), resource usage colors (--res-*) and system colors (--system-*); the frame uses neutral grey (foundations.md §Colors)")


_STRING_KEYS = {}


def string_keys():
    """zh.json keys (nested ones joined with a.b); None without a string table, skipping t() key checks."""
    d = STRINGS["dir"]
    if d not in _STRING_KEYS:
        f = d / "zh.json"
        try:
            _STRING_KEYS[d] = set(flat_strings(json.loads(f.read_text(encoding="utf-8")))) if f.exists() else None
        except ValueError:
            _STRING_KEYS[d] = None
    return _STRING_KEYS[d]


def check_t_keys(rep, path, code_lines):
    keys = string_keys()
    if keys is None:
        return
    for i, c in enumerate(code_lines):
        for m in T_CALL.finditer(c):
            if m.group(1) not in keys:
                rep.add("error", path, i + 1, "H15", f"the key in t(\"{m.group(1)}\") is not in {STRINGS['dir'].name}/zh.json")


def check_common(rep, path, lines, code_lines, i, allowed):
    """Shared by CSS / HTML / scripts: H9 toast and emoji, H12 green, H14 Chinese."""
    raw, code = lines[i], code_lines[i]
    check_green_line(rep, path, code, raw, i)
    if TOAST.search(code) and not allowed(i, "H9"):
        rep.add("error", path, i + 1, "H9", "no toast: results are written in place (foundations.md §Copy)")
    if EMOJI.search(code) and not allowed(i, "H9"):
        rep.add("error", path, i + 1, "H9", "emoji in interface text")
    if CJK.search(code) and not allowed(i, "H14"):
        rep.add("error", path, i + 1, "H14", H14_WEB_MSG)


def web_allowed(lines, scripted):
    def allowed(i, rule):
        if "lint:" in lines[i]:
            return True
        if scripted:
            m = near(lines, i, r"(?:design-lint:\s*allow\s+(\S+)|//\s*lint:\w+)")
            return bool(m and (m.group(1) is None or rule in m.group(1)))
        return False
    return allowed


def lint_web(path, rep):
    """.html / .css"""
    text = path.read_text(encoding="utf-8", errors="replace")
    lines = text.split("\n")
    code_text = web_code_view(path, text)
    code_lines = code_text.split("\n")
    blank = list(code_text)
    for a, b in theme_token_spans(path, text):
        for k in range(a, b):
            if blank[k] != "\n":
                blank[k] = " "
    color_lines = "".join(blank).split("\n")
    allowed = web_allowed(lines, scripted=False)
    if path.suffix == ".css":
        check_system_css(rep, path, code_text)
    for i, line in enumerate(lines):
        code = code_lines[i]
        own_mark = "lint:" in line
        if path.suffix == ".css":
            check_type_css(rep, path, code, i, line)
        if not own_mark:
            if HTML_COLOR.search(color_lines[i]):
                rep.add("error", path, i + 1, "H5", "raw color: use a design token (design/tokens/tokens.json, foundations.md §Colors)")
            if EASE_IN.search(code):
                rep.add("error", path, i + 1, "H6", "no ease-in (motion.md rule 3)")
            if HTML_ANIM.search(code):
                check_motion(rep, path, lines, i, CSS_MOTION, swift=False)
                if HTML_BARE_TIME.search(re.sub(r"var\(--[\w-]+\)", "", code)):
                    rep.add("error", path, i + 1, "H6", "animation duration written as a number: use var(--duration-*)")
            if path.suffix == ".html" and HTML_BANG.search(code):
                rep.add("error", path, i + 1, "H9", "exclamation mark in interface text")
            for m in HTML_PLACEHOLDER.finditer(code):
                if m.group(2) and not PLACEHOLDER_OK.fullmatch(m.group(2)):
                    rep.add("error", path, i + 1, "H13", H13_MSG.format(m.group(2)))
        check_common(rep, path, lines, code_lines, i, allowed)
    if path.suffix == ".html":
        check_t_keys(rep, path, code_lines)


def lint_script(path, rep):
    """.js / .ts / .tsx: desktop renderer scripts."""
    text = path.read_text(encoding="utf-8", errors="replace")
    lines = text.split("\n")
    code_lines = strip_js_comments(text).split("\n")
    allowed = web_allowed(lines, scripted=True)
    for i, code in enumerate(code_lines):
        strings = [m.group(0)[1:-1] for m in SCRIPT_STRING.finditer(code)]
        if not allowed(i, "H12"):
            check_system_script(rep, path, code, i)
        if not allowed(i, "H16"):
            check_type_script(rep, path, i, strings)
        if not allowed(i, "H5"):
            if HTML_COLOR.search(code):
                rep.add("error", path, i + 1, "H5", "raw color: use a design token (design/tokens/tokens.json, foundations.md §Colors)")
            for s in strings:
                for m in list(TW_ARBITRARY.finditer(s)) + list(TW_PROPERTY.finditer(s)):
                    rep.add("error", path, i + 1, "H5", f"number in a Tailwind arbitrary value {m.group(0)}: use an @theme variable")
                for m in TW_HALF_SPACING.finditer(s):
                    rep.add("error", path, i + 1, "H5", f"spacing {m.group(0)} is not a multiple of 8: --spacing is 8, use whole steps only")
        if not allowed(i, "H6"):
            if EASE_IN.search(code):
                rep.add("error", path, i + 1, "H6", "no ease-in (motion.md rule 3)")
            styled = STYLE_ANIM.search(code)
            if styled or any(TW_ANIM.search(s) for s in strings):
                check_motion(rep, path, lines, i, SCRIPT_MOTION, swift=False)
            if styled and any(HTML_BARE_TIME.search(re.sub(r"var\(--[\w-]+\)", "", s)) for s in strings):
                rep.add("error", path, i + 1, "H6", "animation duration written as a number: use var(--duration-*)")
            for s in strings:
                for m in TW_DURATION.finditer(s):
                    rep.add("error", path, i + 1, "H6", f"animation duration written as a number {m.group(0)}: use var(--duration-*)")
        if not allowed(i, "H13"):
            for m in SCRIPT_PLACEHOLDER.finditer(code):
                v = next((g for g in m.groups() if g is not None), "").strip()
                if v and not PLACEHOLDER_OK.fullmatch(v):
                    rep.add("error", path, i + 1, "H13", H13_MSG.format(v))
        check_common(rep, path, lines, code_lines, i, allowed)
    check_t_keys(rep, path, code_lines)


# ---------------- string tables (H15) and design tokens (H12, H16) ----------------
def flat_strings(obj, prefix=""):
    """{"a": {"b": "x"}} → {"a.b": "x"}; keys starting with $ are descriptions and don not count."""
    out = {}
    for k, v in obj.items():
        if k.startswith("$"):
            continue
        key = prefix + k
        if isinstance(v, dict):
            out.update(flat_strings(v, key + "."))
        else:
            out[key] = v
    return out


def json_line(lines, needle):
    for i, l in enumerate(lines):
        if needle in l:
            return i + 1
    return 1


def copy_issues(key, value, lang):
    if "!" in value or "！" in value:
        yield "H9", f"exclamation mark in the string table: {key}"
    if EMOJI.search(value):
        yield "H9", f"emoji in the string table: {key}"
    if lang == "zh":
        for word, instead in colloquial(value):
            yield "H18", f"{key} “{value}” is colloquial (“{word}”): write {instead} (foundations.md §Copy)"


def lint_apple_copy(path, table, lines, rep):
    for key, spec in table.items():
        if isinstance(spec, str):
            values = {"en": key, "zh": spec}
        elif isinstance(spec, dict) and "from" not in spec:
            values = spec
        else:
            continue  # Shared entries are checked once in en.json and zh.json.
        for lang in ("en", "zh"):
            value = values.get(lang)
            if isinstance(value, str):
                for rule, message in copy_issues(key, value, lang):
                    line = json_line(lines, json.dumps(key, ensure_ascii=False) + ":")
                    rep.add("error", path, line, rule, f"{lang} {message}")


def lint_strings(d, rep):
    """One string table directory: zh.json and en.json keys match one to one; no exclamation marks or emoji in the text."""
    tables = {}
    for name in ("zh", "en"):
        f = d / f"{name}.json"
        if not f.exists():
            rep.add("error", f, 1, "H15", f"missing {name}.json")
            continue
        text = f.read_text(encoding="utf-8")
        try:
            tables[name] = (f, text.split("\n"), flat_strings(json.loads(text)))
        except ValueError as e:
            rep.add("error", f, 1, "H15", f"not valid JSON: {e}")
    if len(tables) < 2:
        return
    (fz, lz, zh), (fe, le, en) = tables["zh"], tables["en"]
    for k in sorted(zh.keys() - en.keys()):
        rep.add("error", fe, 1, "H15", f"en.json is missing {k} (present in zh.json)")
    for k in sorted(en.keys() - zh.keys()):
        rep.add("error", fz, json_line(lz, f'"{k.split(".")[-1]}"'), "H15", f"zh.json is missing {k} (present in en.json)")
    for f, lines, table in tables.values():
        groups = {".".join(k.split(".")[: k.split(".").index("efforts") + 1]) for k in table if "efforts" in k.split(".")[:-1]}
        for group in sorted(groups):
            rep.add("error", f, json_line(lines, '"efforts"'), "H19", f"the string tables contain an effort mapping {group}: efforts are written as the agent's raw values (low, medium, high…), not translated (components §7)")
        for k, v in table.items():
            if not isinstance(v, str):
                continue
            for rule, message in copy_issues(k, v, f.stem):
                rep.add("error", f, json_line(lines, f'"{k.split(".")[-1]}"'), rule, message)
            for word, instead in retired_words(v, "zh" if f.stem == "zh" else "en") + (table_words(v) if f.stem == "zh" else []):
                rep.add("error", f, json_line(lines, f'"{k.split(".")[-1]}"'), "H17", f"{k} contains “{word}”: {instead} (foundations.md §Copy)")


# ---------------- wording (H17) ----------------

# Words the interface no longer uses: (pattern, language, what to write instead). Placeholders are stripped first.
RETIRED_WORDS = [
    (re.compile("机器"), "zh", "a physical device is always 「设备」"),
    (re.compile(r"\bmachines?\b", re.IGNORECASE), "en", "a physical device is a \"device\""),
]
PLACEHOLDER = re.compile(r"\{[^{}]*\}|%(?:\d+\$)?[@dlfsu]+")

# Words the Chinese strings tables (design/strings/zh.json) no longer use (foundations §Copy “Wording”): (pattern,
# what to write instead). The String Catalog keeps hub / node until the SwiftUI side is redone.
TABLE_WORDS = [
    (re.compile(r"\b(?:hub|node)s?\b", re.IGNORECASE), "write the roles as 「中枢」「节点」"),
    (re.compile("磁盘"), "write 「硬盘」"),
]


# Colloquial Chinese the interface does not use (feedback 12): (pattern, what to write instead). Add words here only.
COLLOQUIAL = [
    (re.compile("谁能"), "「使用权限」这类名词"),
    (re.compile("多久"), "「…时长」"),
    (re.compile("在跑"), "「运行中」"),
    (re.compile("要[^，。；]{0,12}才能"), "「需…」"),
    (re.compile("搞"), "具体的动词"),
    (re.compile("咋"), "书面说法"),
    (re.compile("啥"), "书面说法"),
    (re.compile("一下"), "直接写动作"),
    (re.compile("上次用的"), "「上次使用」"),
    (re.compile("连不上"), "「无法连接」"),
    (re.compile("改名"), "「重命名」"),
    (re.compile("没了"), "「已不存在」"),
    (re.compile("直装"), "「直接安装」"),
    (re.compile("^谁$"), "「操作者」"),
    # Session state names (status-names, 2026-12-06): 待处理, 待查看, 已完成, 运行中; 出错 and 空闲 stay.
    (re.compile("需要你"), "「待处理」"),
    (re.compile("做完未看"), "「待查看」"),
    (re.compile("工作中"), "「运行中」"),
    # 等你 and 做完 only as a state name: 等你处理 / 等你回答 / …等你或出错, or the whole text being 做完.
    (re.compile("等你(?:处理|回答|批准|允许|选择|确认|或|$)"), "「待处理」"),
    (re.compile("^(?:已)?做完$|做完(?:的会话|通知)"), "「已完成」"),
]


def table_words(text):
    """The words the Chinese strings table gave up, in one piece of its text, with what to write instead."""
    plain = PLACEHOLDER.sub("", text)
    return [(m.group(0), instead) for pattern, instead in TABLE_WORDS for m in [pattern.search(plain)] if m]


def colloquial(text):
    """The colloquial words in one piece of Chinese interface text, with what to write instead."""
    plain = PLACEHOLDER.sub("", text)
    return [(m.group(0), instead) for pattern, instead in COLLOQUIAL for m in [pattern.search(plain)] if m]


def retired_words(text, lang):
    """The retired words in one piece of interface text, with what to write instead."""
    plain = PLACEHOLDER.sub("", text)
    return [(m.group(0), instead) for pattern, in_lang, instead in RETIRED_WORDS if in_lang == lang for m in [pattern.search(plain)] if m]


def lint_xcstrings(path, rep):
    """A String Catalog: H17 in the keys (the source language, English) and in every translation."""
    text = path.read_text(encoding="utf-8")
    lines = text.split("\n")
    try:
        catalog = json.loads(text)
    except ValueError as e:
        rep.add("error", path, 1, "H17", f"not valid JSON: {e}")
        return
    source = catalog.get("sourceLanguage", "en")
    for key, entry in catalog.get("strings", {}).items():
        line = json_line(lines, json.dumps(key, ensure_ascii=False))
        for word, instead in retired_words(key, "zh" if source.startswith("zh") else "en"):
            rep.add("error", path, line, "H17", f"“{key}” contains “{word}”: {instead} (foundations.md §Copy)")
        for lang, loc in (entry.get("localizations") or {}).items():
            value = ((loc or {}).get("stringUnit") or {}).get("value", "")
            for word, instead in retired_words(value, "zh" if lang.startswith("zh") else "en"):
                rep.add("error", path, line, "H17", f"“{key}” {lang} value “{value}” contains “{word}”: {instead} (foundations.md §Copy)")


def walk_json(obj, path=()):
    if isinstance(obj, dict):
        for k, v in obj.items():
            yield from walk_json(v, path + (k,))
    elif isinstance(obj, list):
        for k, v in enumerate(obj):
            yield from walk_json(v, path + (str(k),))
    else:
        yield path, obj


def lint_tokens(path, rep):
    """design/tokens/tokens.json: H8 composite contrast; H12 green only on semantic colors; H16 type roles and dynamic sizes."""
    text = path.read_text(encoding="utf-8")
    lines = text.split("\n")
    try:
        data = json.loads(text)
    except ValueError as e:
        rep.add("error", path, 1, "H16", f"not valid JSON: {e}")
        return
    for keys, v in walk_json(data):
        if not isinstance(v, str) or any("term" in k or SEMANTIC_KEY.match(k) for k in keys) or keys[:1] == ("$expect",):
            continue
        for m in CSS_COLOR_LIT.finditer(v):
            rgb = css_color_rgb(m.group(0))
            if rgb and is_green(*rgb):
                rep.add("error", path, json_line(lines, m.group(0)), "H12",
                        f"green {m.group(0)} ({'.'.join(keys)}): green goes only in the semantic colors for success, passed and added (ok*, add*, diff*, syn*, git*), resource usage colors (res*) and system colors (system*); the frame uses neutral grey (foundations.md §Colors)")
    for section, theme, key, detail in contrast_issues(data, complete=path.resolve() == TOKENS_JSON):
        start = json_line(lines, f'"{section}"') - 1
        start += json_line(lines[start:], f'"{theme}"') - 1
        rep.add("error", path, start + json_line(lines[start:], f'"{key}"'), "H8", detail)
    check_type_tokens(rep, path, lines, data.get("type") or {})


def check_type_tokens(rep, path, lines, ty):
    """H16: a role points only at one scale step; every dynamic large size writes all of touch styles."""
    scale = ty.get("scale") or {}
    for role, r in ty.items():
        if role.startswith("$") or role in ("scale", "dynamic") or not isinstance(r, dict):
            continue
        ln = json_line(lines, f'"{role}"')
        for end in ("desktop", "touch"):
            if end not in r:
                continue
            v = r[end]
            if not isinstance(v, str) or v not in (scale.get(end) or {}):
                names = ", ".join(scale.get(end) or {}) or "(no scale)"
                rep.add("error", path, ln, "H16", f"type.{role}.{end} is {v!r}: it must be one step of scale.{end} ({names}); hierarchy comes from weight and color (foundations §Type)")
    for size, styles in (ty.get("dynamic") or {}).items():
        if size.startswith("$"):
            continue
        missing = [k for k in (scale.get("touch") or {}) if k not in styles]
        if missing:
            rep.add("error", path, json_line(lines, f'"{size}"'), "H16", f"type.dynamic.{size} is missing {', '.join(missing)}: every large size must write all iOS text styles")


def type_roles():
    """Desktop text utilities can name a type role or a color."""
    if "roles" not in _TYPE:
        try:
            tokens = json.loads(TOKENS_JSON.read_text(encoding="utf-8"))
            ty, colors = tokens["type"], tokens["color"]
        except (OSError, ValueError, KeyError):
            _TYPE["roles"] = None
            return None
        _TYPE["roles"] = {
            "desktop": {k for k, v in ty.items() if isinstance(v, dict) and "desktop" in v and k not in ("scale", "dynamic")},
            "colors": {k for theme in colors.values() if isinstance(theme, dict) for k in theme},
        }
    return _TYPE["roles"]


_TYPE = {}
TEXT_UTIL = re.compile(r"(?<![\w-])(?:[\w-]+:)*text-(\[[^\]]*\]|\([^)]*\)|[\w-]+)")
TEXT_NOT_SIZE = {"left", "center", "right", "justify", "start", "end", "wrap", "nowrap", "balance", "pretty", "ellipsis", "clip",
                 "inherit", "current", "transparent", "black", "white"}
CSS_FONT_SIZE = re.compile(r"(?<![\w-])font-size\s*:\s*([^;}]+)")


def check_type_script(rep, path, i, strings):
    """H16: type classes in desktop scripts use only desktop roles."""
    roles = type_roles()
    if roles is None:
        return
    for s_ in strings:
        for m in TEXT_UTIL.finditer(s_):
            name = m.group(1)
            if name in TEXT_NOT_SIZE or name in roles["colors"] or name in roles["desktop"]:
                continue
            rep.add("error", path, i + 1, "H16", f"type size text-{name}: on desktop use only {', '.join(sorted('text-' + r for r in roles['desktop']))} (foundations §Type)")


def check_type_css(rep, path, code, i, raw):
    """H16: CSS font-size uses only desktop role variables."""
    roles = type_roles()
    if roles is None or "lint:" in raw:
        return
    for m in CSS_FONT_SIZE.finditer(code):
        v = m.group(1).strip()
        u = re.fullmatch(r"var\(--text-([\w-]+)\)", v)
        if v == "inherit" or (u and u.group(1) in roles["desktop"]):
            continue
        rep.add("error", path, i + 1, "H16", f"font-size: {v}: on desktop use only {', '.join(sorted('var(--text-' + r + ')' for r in roles['desktop']))} (foundations §Type)")


def walk(d):
    suffixes = {".swift", ".xcstrings"} | WEB_SUFFIXES
    for dirpath, dirnames, filenames in os.walk(d):
        dirnames[:] = sorted(x for x in dirnames if x not in SKIP_DIRS)
        for f in sorted(filenames):
            p = Path(dirpath) / f
            if p.suffix in suffixes and not f.endswith(".d.ts"):
                yield p


def targets(args):
    if args:
        for a in args:
            p = Path(a)
            if p.is_dir() and (p / "zh.json").exists():
                yield p
            elif p.is_dir():
                yield from walk(p)
            else:
                yield p
    else:
        yield from walk(DESKTOP_SRC)
        yield from (p for p in walk(ROOT) if p.suffix in (".swift", ".xcstrings"))
        if TOKENS_JSON.exists():
            yield TOKENS_JSON
        if STRINGS["dir"].is_dir():
            yield STRINGS["dir"]


def read_apple_table(path, rep):
    try:
        text = path.read_text(encoding="utf-8")
        table = json.loads(text)
        if not isinstance(table, dict):
            raise ValueError("expected a JSON object")
        return table, text.splitlines()
    except (OSError, ValueError) as error:
        rep.add("error", path, 1, "H20", f"cannot read the Apple string table, {error}")
        return None, []


def lint(paths):
    rep = Report()
    apple_keys = None
    apple_tables = {}

    def apple_table(path):
        path = path.resolve()
        if path not in apple_tables:
            apple_tables[path] = read_apple_table(path, rep)
        return apple_tables[path]

    seen = set()
    for p in paths:
        p = Path(p)
        if p in seen:
            continue
        seen.add(p)
        if p.is_dir():
            lint_strings(p, rep)
            p = p / "apple.json"
            if not p.is_file() or p in seen:
                continue
            seen.add(p)
        if p.name == "apple.json":
            table, lines = apple_table(p)
            if table is not None:
                lint_apple_copy(p, table, lines, rep)
        elif p.suffix == ".swift":
            if apple_keys is None:
                table, _ = apple_table(STRINGS["dir"] / "apple.json")
                apple_keys = lookup_index(table) if table is not None else ()
            lint_swift(p, rep, apple_keys)
        elif p.suffix == ".json":
            lint_tokens(p, rep)
        elif p.suffix == ".xcstrings":
            lint_xcstrings(p, rep)
        elif p.suffix in SCRIPT_SUFFIXES:
            lint_script(p, rep)
        elif p.suffix in WEB_SUFFIXES:
            lint_web(p, rep)
    return rep


def expected(p):
    """The sample first line (or a JSON "$expect", or the string table directory zh.json "$expect") writes expect: H5=2 H6=0 H9=1."""
    if p.is_dir():
        src = json.loads((p / "zh.json").read_text(encoding="utf-8")).get("$expect", "")
    elif p.suffix in (".json", ".xcstrings"):
        src = json.loads(p.read_text(encoding="utf-8")).get("$expect", "")
    else:
        src = p.read_text(encoding="utf-8").splitlines()[0]
    return dict((k, int(v)) for k, v in re.findall(r"(H\d+)=(\d+)", src))


def self_test():
    # Fragments skip absent tokens. Check both a missing token and a missing theme in full mode.
    missing = {(section, theme, key) for section, theme, key, _ in contrast_issues({"color": {"light": {}}}, complete=True)}
    ok = {("color", "light", "text"), ("color", "dark", "dark")} <= missing
    print(("PASS " if ok else "FAIL ") + "incomplete-contrast-palette")
    STRINGS["dir"] = TESTS / "strings-ok"
    for p in sorted(TESTS.iterdir()):
        if p.is_dir():
            if not p.name.startswith("strings-"):
                continue
        elif p.suffix not in {".swift", ".json", ".xcstrings"} | WEB_SUFFIXES:
            continue
        want = expected(p)
        rep = lint([p])
        got = {}
        for _, _, _, rule, _ in rep.errors():
            got[rule] = got.get(rule, 0) + 1
        bad = {k: (want.get(k, 0), got.get(k, 0)) for k in set(want) | set(got) if want.get(k, 0) != got.get(k, 0)}
        print(("PASS " if not bad else "FAIL ") + p.name + ("" if not bad else f" expected/actual {bad}"))
        if bad:
            ok = False
            for item in rep.items:
                print("     ", item)
    return ok


def main():
    if sys.argv[1:] == ["--self-test"]:
        sys.exit(0 if self_test() else 1)
    rep = lint(list(targets(sys.argv[1:])))
    sys.exit(1 if rep.print() else 0)


if __name__ == "__main__":
    main()
