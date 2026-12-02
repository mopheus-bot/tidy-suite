#!/usr/bin/env python3
"""Strip the internal milestone vocabulary out of the public source tree.

The tree was written against an internal vocabulary that a reader outside the
project cannot decode:

  * release versions      -- `v0.11.5`, `v2`
  * milestone codes       -- `H7b`, `H5.3.1`, `M3.5`
  * spec section pointers -- `§8.3.1`
  * spec document names   -- `DB-HARDEN.md`, `V2-M1.md`, `IA-V3.md`
  * pull-request pointers -- `PR 3`, `PR-B`
  * question ids          -- `Q1.1.d`
  * sweep counters        -- `Pass 13`

All of it is stripped, but the prose around it has to survive intact: a
comment that reads `// + polish (2026-08-17)` is worse than the one it
replaced. So the scrub is done in three movements.

  1. Re-order. A comment that opens with a run of codes and a date is a
     change header: `v2 M2+ H1.1 (2026-08-17) -- the "Disable 2FA" route`.
     The codes go, the date stays, and the sentence moves to the front:
     `the "Disable 2FA" route (2026-08-17)`.

  2. Delete. The tokens above are removed, along with the punctuation that
     was holding them in place.

  3. Repair. Whatever the deletion left dangling -- an orphaned bracket, a
     preposition with nothing after it, a lowercase sentence start -- is put
     back together.

The scan is a lexer, not a line scan. The tree is full of template
literals that hold CSS and HTML, and a line scan cannot tell a comment
from the inside of a string: `var(--primary)` in a stylesheet is not a
comment and must not be touched. So the file is walked properly -- strings,
template literals, and their `${}` expressions are stepped over, and only
real comments are rewritten.

Only comment text is touched, and only on lines that actually carry a
token. A line with nothing to strip is left byte-for-byte alone, so the
diff stays readable and the code stays untouched.

Run from the repository root:  python3 app/scripts/scrub-internal-vocabulary.py
"""
import os
import re
import sys

# --------------------------------------------------------------------------
# The tokens.
# --------------------------------------------------------------------------

# Release versions, in either case: `v0.11.5`, `V2`. The guard keeps a
# version-shaped fragment inside a file name (`PRICING-V4.md`) from being
# mistaken for a version.
VERSION = re.compile(r'(?<![\w.\-])[vV]\d+(?:\.\d+)*(?![-\w])')
# Milestone codes: `H7b`, `H5.3.1`, `H1c.hotfix`, `M3.5`, and the runs
# that list several of them (`H1d/H1e/H1c`, `H5.2-H5.6`).
_CODE_BARE = r'[HM]\d+[a-z]?(?:\.[\w]+)*\+?'
MILESTONE = re.compile(
    r'(?<![\w.\-])' + _CODE_BARE +
    r'(?:(?:\s*/\s*|\s*\+\s*|-\s*|,\s*)' + _CODE_BARE + r')*(?!\w)'
)
# The same code behind a `pre-` or `post-` prefix. A run of them counts
# as one: `post-H1-H3` is one marker, not two.
PREFIXED_CODE = re.compile(
    r'\b(?:pre|post)-' + _CODE_BARE +
    r'(?:(?:\s*/\s*|\s*\+\s*|-\s*|,\s*)' + _CODE_BARE + r')*(?!\w)'
)
# Spec section pointers. A numbered section (`§8.3.1`) points into a
# document that does not ship, so it goes. A named one (`§Level 2`) keeps
# its name and loses only the sign, because the name still says something.
SECTION = re.compile(
    r'§\s*\d+(?:\.\d+)*(?:[a-z])?(?:\s*[-–]\s*\d+(?:\.\d+)*)?\.?'
    r'|§\s*[A-Z](?![a-zA-Z])\.?'
    r'|§\s*"[^"]*"'
    r'|§\s*(?=[A-Za-z])'
)
# Spec document names, with the paths that lead to them. The internal
# design documents do not ship, but a pointer to them still says
# something, so a name becomes "the design notes" rather than vanishing.
DOC_NAME = re.compile(
    r'(?:docs/)?(?:archive/)?(?:\d{4}-\d{2}-closed-sessions/)?'
    r'(?:DB-HARDEN(?:-implementation-log)?|V2-M1|V2-M3-SCHEDULING-TIMEKEEPING|'
    r'V2-PLAN|IA-V3(?:-implementation-log)?|DASHBOARD-V2|NAV-RESTRUCTURE|'
    r'PRICING-DECISION-LOG|PRICING-V2|LLM-SHIFT-PLAN)'
    r'(?:\.md)?'
)
# What a spec document name becomes.
DOC_REPLACEMENT = 'the design notes'
# A file name that opens with a milestone code: `M3.5-FIELD-OPS.md`. The
# code is part of the name, so removing the code on its own would leave a
# dangling `-FIELD-OPS.md` behind.
MILESTONE_FILE = re.compile(
    r'(?<![\w.\-])[HM]\d+(?:\.\d+)?-[A-Z][\w-]*\.md')
# The ones that have a public home.
MILESTONE_FILE_TARGET = {
    'M3.5-FIELD-OPS.md': 'docs/FIELD-OPS.md',
    'M4-IOS-AR-MOBILE.md': 'docs/IOS-AR.md',
    'M4-IOS-M5-CAPTURE-EVERYTHING.md': 'docs/CAPTURE-EVERYTHING.md',
    'M5-STRIPE-CONNECT.md': 'docs/STRIPE-CONNECT.md',
    'M5.2-SCAN-REVIEW.md': 'docs/SCAN-REVIEW.md',
}
# A token that owned the next word. `M5.1a's polygon` reads as `its
# polygon` once the code is gone, not as `'s polygon`.
POSSESSIVE_CODE = re.compile(
    r"(?<![\w.\-])[HM]\d+[a-z]?(?:\.[\w]+)*\+?'s\b")
POSSESSIVE_VERSION = re.compile(
    r"(?<![\w.\-])[vV]\d+(?:\.\d+)*'s\b")
# Pull-request pointers: `PR 3`, `PR-B`, `PR 1d`.
_PULL_BARE = r'PR[- ]?\d+(?:\.\d+)?[a-zA-Z]?\b|PR[- ][A-Z]\b'
PULL = re.compile(
    r'(?<![\w.\-])' + _PULL_BARE +
    r'(?:(?:\s*/\s*|\s*\+\s*|,\s*)' + _PULL_BARE + r')*(?!\w)'
)
# Question ids from the spec: `Q1.1.d`. The lookbehind matters: a `Q`
# that follows a hyphen is part of a file name, not a question id, and
# `ROADMAP-2026-Q3.md` is a file name.
QUESTION = re.compile(r'(?<![\w.\-])Q\d+(?:\.[\w]+)*\b')
# Accessibility sweep counters: `Pass 13`.
SWEEP = re.compile(r'\bPass\s+\d+\b')

ANY_TOKEN = re.compile('|'.join(
    p.pattern for p in (VERSION, MILESTONE, SECTION, DOC_NAME, PULL,
                        QUESTION, SWEEP, PREFIXED_CODE, MILESTONE_FILE,
                        POSSESSIVE_CODE, POSSESSIVE_VERSION)
))

# A date, used by the header re-order.
DATE = r'\d{4}-\d{2}-\d{2}'

# --------------------------------------------------------------------------
# Movement 1: re-order a change header.
# --------------------------------------------------------------------------

HEADER = re.compile(
    r'^(?P<pre>[^\s(][^()]*?)\s*'
    r'\((?P<note>[^()]*)\)'
    r'\s*(?P<sep>[—–:])\s*'
    r'(?P<body>.*)$'
)

# A file name, used to pull document references out of a note.
FILENAME = re.compile(r'[\w./-]+\.md')

# --------------------------------------------------------------------------
# Movement 3: repair.
# --------------------------------------------------------------------------

DANGLING_PREP = (
    r'in|at|since|from|during|per|by|after|before|with|within|of|to|for|and'
)
RE_DANGLING_PREP = re.compile(
    r'\s(' + DANGLING_PREP + r')(?=\s*[,;:!?)\]]*\s*[.!?])'
)
# A preposition with a bracket right after it and nothing in between.
RE_DANGLING_PREP_BRACKET = re.compile(
    r'\s(' + DANGLING_PREP + r')(?=\s*[)\]])'
)
# A preposition stranded in front of a semicolon.
RE_DANGLING_PREP_SEMI = re.compile(r'\s(' + DANGLING_PREP + r')(?=\s*;)')
RE_DANGLING_SINCE = re.compile(
    r'(?<=\s)since\s+(?=(?:has|had|is|was|were|are|do|does|did)\b)'
)
RE_EMPTY_PARENS = re.compile(r'\(\s*\)')
RE_EMPTY_BRACKETS = re.compile(r'\[\s*\]')
RE_DUP_WORD = re.compile(
    r'\b(the|a|an|in|on|and|or|to|for|of|is|was|it|that|with)\s+\1\b',
    re.IGNORECASE,
)
# A hyphen left between two words by a deletion.
RE_HYPHEN = re.compile(r'(?<=\w)\s+-\s+(?=\w)')
# A hyphen left at the head of a word by a deletion.
RE_HEAD_HYPHEN = re.compile(r'(?<=\s)-(?=[A-Za-z])')
# A date that ended up in the middle of a sentence.
RE_MID_DATE = re.compile(
    r'\s+[—–-]\s+\((?P<note>[^()]*\d{4}-\d{2}-\d{2}[^()]*)\)\s+'
)
RE_LEADING_PUNCT = re.compile(r'^[-—–+:,;]\s*')
# A full stop that now leads the line, left by a removed code.
RE_LEADING_STOP = re.compile(r'^\.(?=\s|$)\s*')
# A slash left standing where a code used to be.
RE_ORPHAN_SLASH = re.compile(r'(?<=[\s(])/(?=[\s,.;:!?)\]])')
# An opening bracket left holding a comma or a dash. The dash has to be
# one that stands alone: a CSS custom property is written `var(--ink)`,
# and a dash followed by another dash starts a name rather than being a
# stranded dash.
RE_BRACKET_PUNCT = re.compile(r'\(\s*[,;]\s*')
RE_BRACKET_DASH = re.compile(r'\(\s*[—–-](?![-\w])\s*')

# What a line has to look like before the tidy rules are worth running on
# it: an empty bracket, a bracket holding only punctuation, a space before
# a comma or a full stop, or a doubled word.
ARTIFACT = re.compile(
    r'\(\s*[,;]\s*'
    r'|\(\s*[—–-]\s*'
    r'|\(\s*\)'
    r'|\[\s*\]'
    r'|\s[,;]'
    r'|\s\.(?:\s|$)'
    r'|\b(the|a|an|in|on|and|or|to|for|of|is|was)\s+\1\b',
    re.IGNORECASE,
)


def strip_tokens(text: str, keep_revisions: bool = False) -> str:
    """Remove every internal token from a line of prose.

    A specification document keeps its own revision vocabulary. `v4.1` and
    `PR-A` are how that document names its own revisions and its work
    items, and a reader outside the project can follow them: "Annual
    pricing is not in v4.1" is a sentence. Deleting the version would
    leave "Annual pricing is not" -- a broken one. So in a document the
    revisions stay and the opaque milestone codes go.

    In source code the release versions are meaningless too -- they name
    releases of a product nobody outside the team has heard of -- so they
    go there.
    """
    if not keep_revisions:
        text = re.sub(r'\bpre-v\d+(?:\.\d+)*\b', 'before', text)
        text = re.sub(r'\bpost-v\d+(?:\.\d+)*\b', 'after', text)
    text = SWEEP.sub('pass', text)
    text = MILESTONE_FILE.sub(
        lambda m: MILESTONE_FILE_TARGET.get(m.group(0), DOC_REPLACEMENT),
        text)
    text = POSSESSIVE_CODE.sub('its', text)
    if not keep_revisions:
        text = POSSESSIVE_VERSION.sub('its', text)
    text = DOC_NAME.sub(DOC_REPLACEMENT, text)
    text = SECTION.sub('', text)
    if not keep_revisions:
        text = PULL.sub('', text)
    text = QUESTION.sub('', text)
    text = PREFIXED_CODE.sub('', text)
    if not keep_revisions:
        text = VERSION.sub('', text)
    text = MILESTONE.sub('', text)
    # The operating notes are now reader-facing documents.
    text = re.sub(r'(?:app/)?migrations/AGENTS\.md', 'docs/MIGRATIONS.md', text)
    text = re.sub(r'(?:app/)?AGENTS\.md', 'docs/CONTRIBUTING.md', text)
    return text


def balance(text: str) -> str:
    """Drop the brackets a deletion left unmatched."""
    depth = 0
    out = []
    for char in text:
        if char == '(':
            depth += 1
        elif char == ')':
            if depth == 0:
                continue
            depth -= 1
        out.append(char)
    return ''.join(out)


def repair(text: str, wide: bool = False) -> str:
    """Put back together whatever the deletion left hanging.

    `wide` runs the rules that also tidy lines the deletion never
    touched, which is how a second pass cleans up after a first one.
    """
    if wide:
        text = RE_BRACKET_PUNCT.sub('(', text)
        text = RE_BRACKET_DASH.sub('(', text)
        text = RE_EMPTY_PARENS.sub('', text)
        text = RE_EMPTY_BRACKETS.sub('', text)
        text = re.sub(r'[ \t]+([,;:)])', r'\1', text)
        text = re.sub(r'[ \t]+\.(?=[ \t]|$)', '.', text)
        text = RE_DANGLING_PREP_BRACKET.sub('', text)
        text = RE_DANGLING_PREP_SEMI.sub('', text)
        text = RE_DANGLING_PREP.sub('', text)
        text = RE_DUP_WORD.sub(lambda m: m.group(1), text)
        return text.rstrip()
    # Collapse the runs of spaces the deletion opened up.
    text = re.sub(r'(?<=\S)[ \t]{2,}', ' ', text)
    # Spacing before punctuation -- but a full stop that belongs to a CSS
    # class (`.overview-card`) keeps the space it never had.
    text = re.sub(r'[ \t]+([,;:)])', r'\1', text)
    text = re.sub(r'[ \t]+\.(?=[ \t]|$)', '.', text)
    # A slash stranded where a code used to be.
    text = RE_ORPHAN_SLASH.sub('', text)
    text = re.sub(r'\(\s+', '(', text)
    text = RE_BRACKET_PUNCT.sub('(', text)
    text = RE_BRACKET_DASH.sub('(', text)
    text = RE_EMPTY_PARENS.sub('', text)
    text = RE_EMPTY_BRACKETS.sub('', text)
    # An empty bracket leaves behind the spacing that was holding it.
    text = re.sub(r'(?<=\S)[ \t]{2,}', ' ', text)
    text = re.sub(r'[ \t]+([,;:)])', r'\1', text)
    # A hyphen stranded between two words, or at the head of one.
    text = RE_HYPHEN.sub(' ', text)
    text = RE_HEAD_HYPHEN.sub(' ', text)
    # A date stranded in the middle of a sentence.
    text = RE_MID_DATE.sub(lambda m: f' ({m.group("note")}) — ', text)
    # A preposition with nothing after it.
    text = RE_DANGLING_SINCE.sub('', text)
    text = RE_DANGLING_PREP.sub('', text)
    text = RE_DANGLING_PREP_BRACKET.sub('', text)
    text = RE_DANGLING_PREP_SEMI.sub('', text)
    # A doubled word.
    text = RE_DUP_WORD.sub(lambda m: m.group(1), text)
    # A dash left dangling in front of punctuation.
    text = re.sub(r'[-—–][ \t]*(?=[,.;:!?)\]])', '', text)
    # The final sweep: close whatever gap the removals opened.
    text = re.sub(r'(?<=\S)[ \t]{2,}', ' ', text)
    text = re.sub(r'[ \t]+([,;:)])', r'\1', text)
    text = re.sub(r'\(\s*\)', '', text)
    return text.rstrip()


def is_pure_prefix(text: str) -> bool:
    """True when a run of text is nothing but codes and punctuation."""
    remainder = strip_tokens(text)
    remainder = re.sub(r'[-—–+:,;/&|()\[\]]', '', remainder)
    return not remainder.strip()


def reorder(text: str) -> str:
    """Move a change header's date to the end of its sentence."""
    match = HEADER.match(text)
    if match is None:
        return text
    pre = match.group('pre').strip()
    note = match.group('note').strip()
    body = match.group('body').strip()
    if not body:
        return text
    # The prefix has to be made of codes, or this is not a change header.
    if not ANY_TOKEN.search(pre) or not is_pure_prefix(pre):
        return text
    # The body has to be a whole sentence, or the date has nowhere to go.
    # A body that runs on to the next line keeps its own shape.
    if body.count('(') != body.count(')'):
        return body
    # A body that ends on a connector is the first half of a sentence.
    if body[-1] in '+&,;:/\\—–' or body.split()[-1].lower() in (
            'and', 'or', 'the', 'a', 'an', 'of', 'to', 'with', 'for', 'in',
            'on', 'at', 'by', 'from', 'per'):
        return text
    # Keep only the date and any plain qualifier from the note.
    note = FILENAME.sub('', note)
    note = SECTION.sub('', note)
    note = PULL.sub('', note)
    note = QUESTION.sub('', note)
    note = DOC_NAME.sub('', note)
    note = note.strip(' ,;')
    if not re.search(DATE, note):
        note = ''
    # The body may end with a full stop; the date goes before it.
    trailing = ''
    if body.endswith(('.', '!', '?')):
        trailing = body[-1]
        body = body[:-1]
    # A body that does not end a sentence cannot take a date at its end:
    # the sentence carries on into the next comment line, and a date
    # parked in the middle of it reads as part of the sentence.
    if note and trailing:
        return f'{body} ({note}){trailing}'
    return body + trailing


def scrub_body(body: str, wide: bool = False, balance_it: bool = True,
               keep_revisions: bool = False) -> str:
    """Scrub the text of one comment, without its markers."""
    if not ANY_TOKEN.search(body):
        # A line the deletion never reached can still be holding an
        # artifact, but only if it actually looks like one.
        if wide and ARTIFACT.search(body):
            return repair(body, wide=True)
        return body
    stripped = body.strip()
    # A comment that opens with a code lost its subject when the code
    # went; one that opens with a word never had one to lose, and its
    # lower case is the author's, not an artifact.
    opened_with_token = bool(ANY_TOKEN.match(stripped))
    # Movement 1 -- only when the comment opens with a run of codes.
    if ANY_TOKEN.match(stripped) and '(' in stripped:
        reordered = reorder(stripped)
        if reordered != stripped:
            body = reordered
    # Movement 2 and 3.
    body = strip_tokens(body, keep_revisions)
    body = body.lstrip()
    body = repair(body)
    # A line that opens with a closing bracket continues the line above it,
    # so its brackets are not this line's business.
    if balance_it and not body.startswith((')', ',', ';', ':')):
        body = balance(body)
    # A sentence that lost its subject should start with a capital again.
    body = RE_LEADING_PUNCT.sub('', body)
    body = RE_LEADING_STOP.sub('', body)
    # A word that is already camel case -- `iOS`, `iPhone` -- is a name,
    # not a sentence that lost its capital.
    if (opened_with_token and body[:1].islower()
            and not (len(body) > 1 and body[1].isupper())):
        body = body[0].upper() + body[1:]
    return body


# --------------------------------------------------------------------------
# The lexer.
# --------------------------------------------------------------------------

TEXT_EXT = {'.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.sql', '.html',
            '.md', '.swift', '.toml', '.css', '.yml', '.yaml'}
SKIP_DIRS = {'node_modules', '.git', '.wrangler', 'dist', 'tmp', '.hermes'}

# Lines that carry an assertion are left alone in a test file: a test that
# reads a source file and asserts on its exact text must not have that
# text edited out from under it.
ASSERTION = re.compile(
    r'\b(expect|toMatch|toContain|toBe|toEqual|toHaveLength|readFileSync|'
    r'toMatchSnapshot|assert|toBeTruthy|toBeFalsy)\s*\('
)
# A quoted literal -- a string or a regular expression. A comment that
# quotes an assertion is a comment about text the test pins, so it has
# to stay in step with it. A comment that merely mentions the word
# "expect" is prose, and prose is what the scrub is for.
LITERAL = re.compile(
    r"/[^/\n]+/[gimsuy]*"
    r"|'(?:[^'\\\n]|\\.)*'"
    r'|"(?:[^"\\\n]|\\.)*"'
)


def skip_quoted(source: str, i: int, n: int) -> int:
    """Return the index just past the string literal that starts at i."""
    quote = source[i]
    j = i + 1
    while j < n:
        c = source[j]
        if c == '\\':
            j += 2
            continue
        if c == quote:
            return j + 1
        if c == '\n':
            return j
        j += 1
    return n


def skip_template(source: str, i: int, n: int) -> int:
    """Return the index just past the template literal that starts at i."""
    j = i + 1
    while j < n:
        c = source[j]
        if c == '\\':
            j += 2
            continue
        if c == '`':
            return j + 1
        if c == '$' and j + 1 < n and source[j + 1] == '{':
            j = skip_braces(source, j + 2, n)
            continue
        if c == '/' and starts_regex(source, j):
            j = skip_regex(source, j, n)
            continue
        j += 1
    return n


# The characters that can come before a `/` and still leave the parser
# expecting an expression. A `/` after one of them opens a regular
# expression; after anything else it is a division.
REGEX_PRECEDERS = set('(,=:[!&|?{};\n+-*%~^<>')
WORD_END = set(')]}')


def starts_regex(source: str, i: int) -> bool:
    """True when the `/` at i opens a regular expression literal."""
    j = i - 1
    while j >= 0 and source[j] in ' \t':
        j -= 1
    if j < 0:
        return True
    c = source[j]
    if c in WORD_END:
        return False
    if c.isalnum() or c in '_$"\'':
        return False
    return True


def skip_regex(source: str, i: int, n: int) -> int:
    """Return the index just past the regular expression at i."""
    j = i + 1
    in_class = False
    while j < n:
        c = source[j]
        if c == '\\':
            j += 2
            continue
        if c == '\n':
            return j
        if c == '[':
            in_class = True
        elif c == ']':
            in_class = False
        elif c == '/' and not in_class:
            j += 1
            while j < n and source[j].isalpha():
                j += 1
            return j
        j += 1
    return n


def skip_braces(source: str, i: int, n: int) -> int:
    """Return the index just past the `}` that closes the `{` before i."""
    depth = 1
    while i < n:
        c = source[i]
        if c == '\\':
            i += 2
            continue
        if c in ('"', "'"):
            i = skip_quoted(source, i, n)
            continue
        if c == '`':
            i = skip_template(source, i, n)
            continue
        if c == '/' and i + 1 < n and source[i + 1] == '/':
            j = source.find('\n', i)
            i = n if j == -1 else j + 1
            continue
        if c == '/' and i + 1 < n and source[i + 1] == '*':
            j = source.find('*/', i + 2)
            i = n if j == -1 else j + 2
            continue
        if c == '/' and starts_regex(source, i):
            i = skip_regex(source, i, n)
            continue
        if c == '{':
            depth += 1
        elif c == '}':
            depth -= 1
            if depth == 0:
                return i + 1
        i += 1
    return n


def scrub_js(source: str, guard: bool, wide: bool = False) -> str:
    """Scrub the comments of a JavaScript-family file."""
    out = []
    i = 0
    n = len(source)
    while i < n:
        c = source[i]
        nxt = source[i + 1] if i + 1 < n else ''

        if c == '/' and nxt == '/':
            j = source.find('\n', i)
            if j == -1:
                j = n
            body = source[i + 2:j]
            if guard and ASSERTION.search(body) and LITERAL.search(body):
                out.append(source[i:j])
            else:
                updated = scrub_comment_body(body, wide)
                if updated.strip() or not body.strip():
                    out.append('//' + updated)
                else:
                    out.append('')  # the comment said nothing but a pointer
            i = j
            continue

        if c == '/' and nxt == '*':
            j = source.find('*/', i + 2)
            if j == -1:
                j = n
                block = source[i + 2:]
                end = ''
            else:
                block = source[i + 2:j]
                end = '*/'
            if guard and ASSERTION.search(block) and LITERAL.search(block):
                out.append(source[i:j] + end)
            else:
                out.append('/*' + scrub_block_comment(block, wide) + end)
            i = j + (2 if end else 0)
            continue

        if c in ('"', "'"):
            j = skip_quoted(source, i, n)
            out.append(source[i:j])
            i = j
            continue

        if c == '/' and starts_regex(source, i):
            # A regular expression can hold a quote character, and the
            # quote is not a string boundary. Stepping over the whole
            # literal keeps the two apart.
            j = skip_regex(source, i, n)
            out.append(source[i:j])
            i = j
            continue

        if c == '`':
            j = skip_template(source, i, n)
            out.append(scrub_template(source[i:j], wide))
            i = j
            continue

        out.append(c)
        i += 1
    return ''.join(out)


def scrub_template(literal: str, wide: bool) -> str:
    """Scrub the stylesheet and the script inside a template literal.

    A template that carries a `<style>` block holds CSS with real
    comments in it, and those comments are read by whoever opens the
    file. The template is stepped over as a string by the lexer, so the
    regions inside it have to be scrubbed here.

    Only those regions are touched. The rest of the template -- the
    markup, the expressions -- is copied through byte for byte, because
    a template is code, and a tool that edits code by accident is a bug.
    """
    if len(literal) < 2 or not literal.endswith('`'):
        # An unterminated template means the lexer lost track of it. The
        # only safe thing to do with one is leave it alone.
        return literal
    inner = literal[1:-1]
    if '<style' not in inner.lower() and '<script' not in inner.lower():
        return literal
    out = []
    i = 0
    n = len(inner)
    while i < n:
        if inner[i:i + 6].lower() == '<style':
            j = inner.lower().find('</style>', i)
            if j == -1:
                out.append(inner[i:])
                break
            out.append(scrub_css(inner[i:j], wide))
            i = j
            continue
        if inner[i:i + 7].lower() == '<script':
            j = inner.lower().find('</script>', i)
            if j == -1:
                out.append(inner[i:])
                break
            out.append(scrub_js(inner[i:j], guard=False, wide=wide))
            i = j
            continue
        out.append(inner[i])
        i += 1
    return '`' + ''.join(out) + '`'


def scrub_comment_body(body: str, wide: bool,
                       keep_revisions: bool = False) -> str:
    """Scrub one comment's text, keeping its indentation."""
    lead = body[:len(body) - len(body.lstrip())]
    text = body[len(lead):]
    updated = scrub_body(text, wide, keep_revisions=keep_revisions)
    if updated == text:
        return body
    return lead + updated


def scrub_block_comment(block: str, wide: bool) -> str:
    """Scrub the text of a block comment, keeping its shape.

    A block comment is one comment that happens to span several lines, so
    its brackets are balanced across the whole block. A parenthesis opened
    on one line and closed on the next is a pair, not a stray.
    """
    lines = block.split('\n')
    leads = []
    texts = []
    for line in lines:
        stripped = line.strip()
        match = re.match(r'^(\s*\*\s?)(.*)$', line) if stripped.startswith('*') \
            else None
        if match:
            leads.append(match.group(1))
            texts.append(match.group(2))
        else:
            lead = line[:len(line) - len(line.lstrip())]
            leads.append(lead)
            texts.append(line[len(lead):])
    scrubbed = [scrub_body(text, wide, balance_it=False) for text in texts]
    # Balance the block as a whole, then put the lines back.
    joined = '\n'.join(scrubbed)
    joined = balance(joined)
    parts = joined.split('\n')
    out = []
    for lead, part in zip(leads, parts):
        out.append(lead + part)
    return '\n'.join(out)


def scrub_sql(source: str, wide: bool = False) -> str:
    """Scrub the text of SQL comment lines, stepping over string literals."""
    out = []
    i = 0
    n = len(source)
    while i < n:
        c = source[i]
        if c == '-' and source[i + 1:i + 2] == '-':
            j = source.find('\n', i)
            if j == -1:
                j = n
            body = source[i + 2:j]
            out.append('--' + scrub_comment_body(body, wide))
            i = j
            continue
        if c == "'":
            j = skip_quoted(source, i, n)
            out.append(source[i:j])
            i = j
            continue
        out.append(c)
        i += 1
    return ''.join(out)


def scrub_html(source: str, wide: bool = False) -> str:
    """Scrub the text of HTML comments and of the scripts inside a page."""
    out = []
    i = 0
    n = len(source)
    while i < n:
        if source.startswith('<!--', i):
            j = source.find('-->', i + 4)
            if j == -1:
                j = n
                body = source[i + 4:]
                end = ''
            else:
                body = source[i + 4:j]
                end = '-->'
            out.append('<!--' + scrub_comment_body(body, wide) + end)
            i = j + (3 if end else 0)
            continue
        if source[i:i + 7].lower() == '<script':
            j = source.lower().find('</script>', i)
            if j == -1:
                j = n
            out.append(scrub_js(source[i:j], guard=False, wide=wide))
            i = j
            continue
        if source[i:i + 6].lower() == '<style':
            j = source.lower().find('</style>', i)
            if j == -1:
                j = n
            out.append(scrub_css(source[i:j], wide))
            i = j
            continue
        out.append(source[i])
        i += 1
    return ''.join(out)


def scrub_markdown(source: str, wide: bool = False) -> str:
    """Scrub Markdown prose, leaving code fences alone."""
    out = []
    in_fence = False
    for line in source.split('\n'):
        if line.strip().startswith('```'):
            in_fence = not in_fence
            out.append(line)
            continue
        if in_fence:
            out.append(line)
            continue
        stripped = line.strip()
        # A table row keeps its pipes; the cells are scrubbed individually.
        if stripped.startswith('|'):
            indent = line[:len(line) - len(line.lstrip())]
            cells = line.strip().split('|')
            out.append(indent + '|'.join(
                fix_bold(scrub_comment_body(c, wide, keep_revisions=True))
                for c in cells))
            continue
        out.append(scrub_markdown_line(line, wide))
    return '\n'.join(out)


# A Markdown link: the label is prose, the target is a path.
MD_LINK = re.compile(r'(\[[^\]]*\]\()([^)]*)(\))')


def fix_bold(text: str) -> str:
    """Close the gap an opening bold marker is left with.

    `**M3.5 field-ops**` loses the code and leaves `** field-ops**`. The
    markers are paired up first: an opening marker is followed by the
    word it opens, a closing marker by the space before the next word,
    and only the opening one is closed up.
    """
    parts = re.split(r'(\*\*)', text)
    out = []
    opening = True
    for part in parts:
        if part == '**':
            out.append(part)
            opening = not opening
            continue
        if not opening and out and out[-1] == '**':
            part = part.lstrip()
        out.append(part)
    return ''.join(out)


def scrub_markdown_line(line: str, wide: bool) -> str:
    """Scrub one Markdown line, leaving link targets alone."""
    out = []
    index = 0
    for match in MD_LINK.finditer(line):
        out.append(scrub_comment_body(line[index:match.start()], wide,
                                      keep_revisions=True))
        out.append(match.group(1))
        out.append(match.group(2))
        out.append(match.group(3))
        index = match.end()
    out.append(scrub_comment_body(line[index:], wide, keep_revisions=True))
    return fix_bold(''.join(out))


def scrub_labels(source: str, wide: bool = False) -> str:
    """Rewrite the first string argument of describe / it / test.

    A test label is prose, and the source of a string literal elsewhere in
    the file is code. Only the labels are touched.
    """
    label = re.compile(r"\b(describe|it|test)(\.skip|\.only)?\(\s*(['\"`])")

    out = []
    index = 0
    while True:
        match = label.search(source, index)
        if match is None:
            out.append(source[index:])
            break
        quote = match.group(3)
        start = match.end() - 1
        end = source.find(quote, start + 1)
        if end == -1:
            out.append(source[index:])
            break
        literal = source[start:end + 1]
        out.append(source[index:start])
        out.append(quote + scrub_comment_body(literal[1:-1], wide) + quote)
        index = end + 1
    return ''.join(out)


def scrub_css(source: str, wide: bool = False) -> str:
    """Scrub the text of CSS comments.

    A CSS custom property starts with two dashes, so the comment has to
    be read as a comment: `var(--ink)` is code, and only `/* ... */` is
    prose.
    """
    out = []
    i = 0
    n = len(source)
    while i < n:
        if source.startswith('/*', i):
            j = source.find('*/', i + 2)
            if j == -1:
                out.append('/*' + scrub_block_comment(source[i + 2:], wide))
                break
            inner = source[i + 2:j]
            # The space before the closing marker is the author's; the
            # scrub is not allowed to take it.
            trailing = inner[len(inner.rstrip()):]
            out.append('/*' + scrub_block_comment(inner, wide) + trailing
                       + '*/')
            i = j + 2
            continue
        out.append(source[i])
        i += 1
    return ''.join(out)


def scrub_swift(source: str, wide: bool = False) -> str:
    """Scrub the text of Swift comments, stepping over string literals.

    Swift nests block comments, so the block comment scanner counts its
    own depth rather than stopping at the first `*/`. The string forms
    that would otherwise be mistaken for code -- the triple-quoted
    multi-line string and the raw string -- are stepped over whole.
    """
    out = []
    i = 0
    n = len(source)
    while i < n:
        if source.startswith('//', i):
            j = source.find('\n', i)
            if j == -1:
                j = n
            out.append('//' + scrub_comment_body(source[i + 2:j], wide))
            i = j
            continue
        if source.startswith('/*', i):
            j = i + 2
            depth = 1
            while j < n and depth:
                if source.startswith('/*', j):
                    depth += 1
                    j += 2
                    continue
                if source.startswith('*/', j):
                    depth -= 1
                    j += 2
                    continue
                j += 1
            out.append(scrub_block_comment(source[i:j], wide))
            i = j
            continue
        if source.startswith('"""', i):
            j = source.find('"""', i + 3)
            j = n if j == -1 else j + 3
            out.append(source[i:j])
            i = j
            continue
        if source.startswith('#"', i):
            j = source.find('"#', i + 2)
            j = n if j == -1 else j + 2
            out.append(source[i:j])
            i = j
            continue
        if source[i] == '"':
            j = skip_quoted(source, i, n)
            out.append(source[i:j])
            i = j
            continue
        out.append(source[i])
        i += 1
    return ''.join(out)


def scrub_toml(source: str, wide: bool = False) -> str:
    """Scrub the text of TOML comments, stepping over string literals."""
    out = []
    i = 0
    n = len(source)
    while i < n:
        if source[i] == '#':
            j = source.find('\n', i)
            if j == -1:
                j = n
            out.append('#' + scrub_comment_body(source[i + 1:j], wide))
            i = j
            continue
        if source.startswith('"""', i) or source.startswith("'''", i):
            quote = source[i:i + 3]
            j = source.find(quote, i + 3)
            j = n if j == -1 else j + 3
            out.append(source[i:j])
            i = j
            continue
        if source[i] in '"\'':
            j = skip_quoted(source, i, n)
            out.append(source[i:j])
            i = j
            continue
        out.append(source[i])
        i += 1
    return ''.join(out)


def scrub_yaml(source: str, wide: bool = False) -> str:
    """Scrub the text of YAML comments.

    A `#` only opens a comment at the start of a line or after a space,
    and never inside a quoted string.
    """
    out = []
    for line in source.split('\n'):
        quote = None
        cut = None
        for index, char in enumerate(line):
            if quote is not None:
                if char == quote:
                    quote = None
                continue
            if char in '"\'':
                quote = char
                continue
            if char == '#' and (index == 0 or line[index - 1] in ' \t'):
                cut = index
                break
        if cut is None:
            out.append(line)
            continue
        out.append(line[:cut] + '#' + scrub_comment_body(line[cut + 1:], wide))
    return '\n'.join(out)


def scrub_file(path: str, ext: str, is_test: bool, wide: bool) -> str:
    """Scrub one file."""
    with open(path, encoding='utf-8') as fh:
        source = fh.read()
    if ext == '.sql':
        source = scrub_sql(source, wide)
    elif ext == '.html':
        source = scrub_html(source, wide)
    elif ext == '.md':
        source = scrub_markdown(source, wide)
    elif ext == '.css':
        source = scrub_css(source, wide)
    elif ext == '.swift':
        source = scrub_swift(source, wide)
    elif ext == '.toml':
        source = scrub_toml(source, wide)
    elif ext in ('.yml', '.yaml'):
        source = scrub_yaml(source, wide)
    else:
        source = scrub_js(source, guard=is_test, wide=wide)
    if is_test:
        source = scrub_labels(source, wide)
    return source


def main() -> int:
    root = os.getcwd()
    files = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
        for name in filenames:
            if os.path.splitext(name)[1] in TEXT_EXT:
                files.append(os.path.join(dirpath, name))

    changed = 0
    for path in sorted(files):
        ext = os.path.splitext(path)[1]
        is_test = path.endswith('.test.ts') or path.endswith('.test.tsx')
        try:
            with open(path, encoding='utf-8') as fh:
                original = fh.read()
        except (UnicodeDecodeError, OSError):
            continue
        updated = scrub_file(path, ext, is_test, wide=False)
        if updated != original:
            with open(path, 'w', encoding='utf-8') as fh:
                fh.write(updated)
            changed += 1

    # A second pass tidies the artifacts the first one left behind, on the
    # lines that now hold nothing but the mess.
    tidied = 0
    for path in sorted(files):
        ext = os.path.splitext(path)[1]
        is_test = path.endswith('.test.ts') or path.endswith('.test.tsx')
        try:
            with open(path, encoding='utf-8') as fh:
                original = fh.read()
        except (UnicodeDecodeError, OSError):
            continue
        updated = scrub_file(path, ext, is_test, wide=True)
        if updated != original:
            with open(path, 'w', encoding='utf-8') as fh:
                fh.write(updated)
            tidied += 1

    print(f'scrubbed {changed} file(s), tidied {tidied} file(s)')
    return 0


if __name__ == '__main__':
    sys.exit(main())
