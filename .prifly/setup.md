---
setup:
  - bun install --frozen-lockfile
---

A single bun package (`bun.lock`), no workspaces and no build step: prifly loads the `.ts` files
directly. The gate is `bun test`, `bun run typecheck` and `bun run check` (biome).

Relies on, outside the worktree:
- `bun` on the PATH.
- SSH access to GitHub: the dev dependency `@prifly/extension-api` is pinned as
  `git+ssh://git@github.com/jimmy927/prifly-extension-api.git#v0.7.0`, so the install clones it
  over ssh with the user's key.

Tests run against the fixtures in `test/fixtures/` only; they need no Instagram sign-in, no
browser and no network beyond the install.
