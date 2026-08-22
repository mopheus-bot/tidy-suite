#!/usr/bin/env sh
# Install the pre-commit git hook. Idempotent — safe to run multiple times.
#
# This is run automatically as part of `pnpm postinstall` (see package.json).
# It can also be run by hand after a fresh clone:
#   sh app/scripts/install-git-hooks.sh
#
# The hook template is a general "guards" entry point — every guard
# (typo-preflight, pci-guard, future ones) lives in app/scripts/*.mjs and
# is invoked from the hook by name. To add a new guard, append it to
# scripts/pre-commit.git-hook.example AND to the package.json pretest /
# predeploy / postinstall chain.

set -e

HOOK_SRC="$(cd "$(dirname "$0")" && pwd)/pre-commit.git-hook.example"
HOOK_DST="$(cd "$(dirname "$0")/../.." && pwd)/.git/hooks/pre-commit"

if [ ! -f "$HOOK_SRC" ]; then
  echo "install-git-hooks: missing $HOOK_SRC" >&2
  exit 1
fi

if [ ! -d "$(dirname "$HOOK_DST")" ]; then
  echo "install-git-hooks: not a git checkout ($(dirname "$HOOK_DST") missing)" >&2
  exit 0
fi

cp "$HOOK_SRC" "$HOOK_DST"
chmod +x "$HOOK_DST"
echo "install-git-hooks: pre-commit hook installed at $HOOK_DST"
