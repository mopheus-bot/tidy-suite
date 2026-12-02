#!/usr/bin/env python3
"""Rewrite references to renamed test files.

`plan-test-renames.py` writes the mapping to `scripts/test-rename-map.txt`.
This script applies the reference half of that rename: every mention of an
old basename, anywhere in the repository, becomes the new basename.

The files themselves are already renamed; this only fixes the text that
points at them.
"""
import os
import re
import sys

TEXT_EXT = {
    '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.sql', '.md', '.json',
    '.html', '.css', '.txt', '.yml', '.yaml', '.sh', '.swift', '.toml',
}
SKIP_DIRS = {'.git', 'node_modules', '.wrangler', 'dist', 'tmp', '.hermes'}


def main() -> int:
    app_dir = os.getcwd()
    root = os.path.dirname(app_dir)
    map_path = os.path.join(app_dir, 'scripts', 'test-rename-map.txt')
    with open(map_path, encoding='utf-8') as fh:
        pairs = [line.split('\t') for line in fh.read().splitlines() if line]

    refs = sorted(
        {
            (os.path.basename(old), os.path.basename(new))
            for old, new in pairs
            if os.path.basename(old) != os.path.basename(new)
        },
        key=lambda pair: -len(pair[0]),
    )
    if not refs:
        print('no renames to rewrite')
        return 0

    pattern = re.compile('|'.join(re.escape(old) for old, _ in refs))
    lookup = dict(refs)

    touched = 0
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
        for name in filenames:
            if os.path.splitext(name)[1] not in TEXT_EXT:
                continue
            path = os.path.join(dirpath, name)
            try:
                with open(path, encoding='utf-8') as fh:
                    original = fh.read()
            except (UnicodeDecodeError, OSError):
                continue
            updated = pattern.sub(lambda m: lookup[m.group(0)], original)
            if updated != original:
                with open(path, 'w', encoding='utf-8') as fh:
                    fh.write(updated)
                touched += 1
    print(f'rewrote references in {touched} file(s)')
    return 0


if __name__ == '__main__':
    sys.exit(main())
