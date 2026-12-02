## What this change does

<!-- One or two sentences. What is different after this pull request? -->

## Why

<!-- The reasoning. What problem does this solve, and what did you
     consider and reject? -->

## How it was verified

-  `pnpm typecheck` passes
-  `pnpm lint` passes with no new errors
-  `pnpm test -- --run` passes
-  The iOS app builds and its tests pass (if this touches `ios/`)
-  Added or updated a test that pins this behaviour
-  Added or updated a note in `docs/DECISIONS.md` if this changes an
      architectural decision

## Notes

<!-- Anything a reviewer should know that does not fit above: a
     migration that needs to be applied by hand, a decision that will
     need revisiting, a follow-up that is deliberately out of scope. -->
