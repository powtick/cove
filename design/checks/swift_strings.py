"""Literal Swift localization lookups (H20), after lint.py has removed comments."""

import re

# The space and dash are layout placeholders, main is a branch, the rest are values and a shell prompt.
UNTRANSLATED = {" ", "—", "main", "%@", "%@%", "+%@", "−%@", "$ %@"}
CALL = re.compile(
    r'\b(?:(?:Text|Label|Button|NSLocalizedString|navigationTitle|accessibilityLabel)\s*\('
    r'|String\s*\(\s*localized\s*:)\s*"'
)
EXPRESSION_TOKEN = re.compile(r'"(?:[^"\\]|\\.)*"|[()]')
LITERAL_TOKEN = re.compile(r'\\.|["\n]')
ARGUMENT_END = re.compile(r"\s*[,)]")
ESCAPES = {r"\n": "\n", r"\r": "\r", r"\t": "\t", r"\0": "\0"}


def interpolation_end(code, start):
    """Balance calls inside an interpolation, ignoring parentheses inside quoted arguments."""
    depth = 1
    for token in EXPRESSION_TOKEN.finditer(code, start):
        if token[0] == "(":
            depth += 1
        elif token[0] == ")":
            depth -= 1
            if depth == 0:
                return token.end()
    return len(code)


def lookup_keys(code):
    """Yield the literal's offset, lookup key, and whether Swift supplies arguments."""
    for call in CALL.finditer(code):
        start = call.end()
        pieces = []
        interpolated = False
        while token := LITERAL_TOKEN.search(code, start):
            pieces.append(code[start:token.start()])
            start = token.end()
            if token[0] == '"':
                if ARGUMENT_END.match(code, start):
                    yield call.end() - 1, "".join(pieces), interpolated
                break
            if token[0] == "\n":
                break
            if token[0] == r"\(":
                interpolated = True
                pieces.append("%@")
                start = interpolation_end(code, start)
            else:
                pieces.append(ESCAPES.get(token[0], token[0][1]))


def lookup_index(table):
    # The source expression doesn't say whether Swift will substitute a string or an integer.
    # Keep exact lookup for literals that already spell out their format specifiers.
    keys = set(table)
    return keys, {key.replace("%lld", "%@") for key in keys}
