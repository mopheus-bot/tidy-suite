#!/usr/bin/env python3
"""Regenerate the test-rename map from git's own rename records.

The map is what `rewrite-test-references.py` uses to fix the text that
points at a renamed test file. If it is ever lost or overwritten, git
still knows which file used to be called what: the rename is recorded in
the index, so `git diff --cached -M --name-status` reports it.
"""
import os
import subprocess
import sys


def main() -> int:
    root = subprocess.run(
        ['git', 'rev-parse', '--show-toplevel'],
        check=True, capture_output=True, text=True,
    ).stdout.strip()

    out = subprocess.run(
        ['git', 'diff', '--cached', '-M', '--name-status'],
        cwd=root, check=True, capture_output=True, text=True,
    ).stdout

    app_prefix = 'app/'
    lines = []
    for line in out.splitlines():
        parts = line.split('\t')
        if not parts[0].startswith('R') or len(parts) != 3:
            continue
        old, new = parts[1], parts[2]
        if not new.endswith('.test.ts'):
            continue
        # Store the paths relative to the app directory, which is where
        # the map is read from.
        old_rel = old[len(app_prefix):] if old.startswith(app_prefix) else old
        new_rel = new[len(app_prefix):] if new.startswith(app_prefix) else new
        lines.append('%s\t%s' % (old_rel, new_rel))

    if not lines:
        print('no renames found in the index', file=sys.stderr)
        return 1

    map_path = os.path.join(root, 'app', 'scripts', 'test-rename-map.txt')
    with open(map_path, 'w', encoding='utf-8') as fh:
        fh.write('\n'.join(lines) + '\n')
    print('wrote %d rename(s) to %s' % (len(lines), map_path))
    return 0


if __name__ == '__main__':
    sys.exit(main())
