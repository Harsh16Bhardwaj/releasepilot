# Local demo inventory — 26 November 2026

Historical v1 snapshot. For the active published baseline, staged recording
branch and running connected services on 28 November, see [RECORDING.md](RECORDING.md).

## Project history

Repository: `D:\ps5`, branch `efficiency/release-controller`.

- `fda397a`: controller workflow/recovery, committed after typecheck and 36/36 tests.
- `8308421`: demo preparation recipe and history separation.
- This document and the bundle recipe are a later maintenance commit.

These are local project commits. No new project push, merge or live release
approval was performed in this maintenance phase.

## Independent demo history

| Worktree | Branch | Commit | Tag |
| --- | --- | --- | --- |
| `D:\ps5\demo-workspaces\bite` | `main` | `90c3516` | `demo-baseline-v1` |
| `D:\ps5\demo-workspaces\bite-redesign` | `efficiency/menu-redesign` | `1a72458` | `demo-redesign-v1` |

The demo exports Bite sources from project commit `8308421` with an allowlist.
Neither worktree includes controller code/history, credentials or project runtime
data. Both are clean. There is no demo remote or published PR yet.

The upgrade diff contains only `apps/bite/src/App.tsx`, `style.css` and
`baseline.css`: enable the server-issued redesign path and restrict the basic
styling to original users. Backend, prices and telemetry are identical.

## Backup and verification

Complete standalone Git bundle: `D:\ps5\demo-workspaces\backups\bite-v1.bundle`.
`git bundle verify` passed. SHA256:
`71C4D1049BF2790738DD53B417EC63213F215D2186732F0D30B6C7D27D8AAFB6`.
It is a local backup; no off-device durability is claimed.

In **both** demo worktrees:

- `npm.cmd ci --ignore-scripts --no-audit --no-fund`: 113 packages installed.
- `npm.cmd run check`: passed.
- `npm.cmd run build`: passed, 2153 modules; clean build identity.
- Started `npm.cmd run bite:production` with distinct ports and SDK disabled for
  these comparison previews. Each uses its own ignored SQLite database.
- `/api/health` returned the matching demo commit and `dirty: false`.
- Page HTTP requests returned 200. No browser visual acceptance was claimed:
  the browser tool reported local browser use disabled in Work settings.

Running comparison previews at completion:

- Before: http://127.0.0.1:3101/
- After: http://127.0.0.1:3102/?preview=redesign
- Safe fallback on upgraded build: http://127.0.0.1:3102/?preview=original

The original project service on 3100 remains separate. Comparison previews are
not Flagsmith rollout evidence; publishing a separate demo repository, human
merge/approval and connected release acceptance remain future steps.
