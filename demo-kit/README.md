# Bite demo history — separate from ReleasePilot development

Recording setup on 28 November: see [RECORDING.md](RECORDING.md). The separate
demo remote now exists, baseline is published and a recording branch has the
redesign staged for the owner to commit. The v1 tags below remain archived.

ReleasePilot's project checkout is `D:\ps5`. Controller/integration fixes belong
on its `efficiency/` branches and project PRs. They are never demonstration PRs.

Run from that checkout after committing the project sources:

```powershell
npm.cmd run demo:prepare
```

The command refuses to overwrite an existing demo or export a dirty project.
It exports an explicit allowlist of Bite source/assets/configuration, creates a
new independent Git repository and makes two actual commits:

| Location | Branch | Purpose |
| --- | --- | --- |
| `demo-workspaces/bite` | `main` | Baseline site, ordinary UI, all order functions |
| `demo-workspaces/bite-redesign` | `efficiency/menu-redesign` | Flag-controlled visual upgrade, ready for a demo PR |

Both folders belong to the **demo repository**, which has a new root commit and
no project history, remote, credentials, runtime data or node_modules copied in.
The redesign folder is a Git worktree; keep the baseline folder because it owns
the Git database. The entire `demo-workspaces/` directory is ignored by the parent.
`DEMO-MANIFEST.json` records the project source revision and purpose inside the
demo. Tags `demo-baseline-v1` and `demo-redesign-v1` preserve the two milestones.
An additional `demo-workspaces/backups/bite-v1.bundle` contains both commits,
branches and tags. Verify it with `git bundle verify <absolute-bundle-path>` from
the demo repository. To recover elsewhere, use `git clone <absolute-bundle-path>
<new-empty-folder>`; the redesign branch will be available from the bundle too.
This is a local backup, not an off-device backup.

## Preview

In the baseline folder run `npm.cmd ci --ignore-scripts`, `npm.cmd run build`,
then `$env:BITE_PORT='3101'; npm.cmd run bite:production`.
In the redesign folder run the same commands with `BITE_PORT='3102'`.

- Baseline: http://127.0.0.1:3101/
- Upgrade preview: http://127.0.0.1:3102/?preview=redesign
- Upgrade fallback: http://127.0.0.1:3102/?preview=original

Each folder has its own ignored SQLite and build output. Neither receives
credentials automatically. Without Flagsmith, normal traffic safely serves the
original. Preview URLs are labelled comparisons, not rollout evidence.

The original is intentionally flatter: square corners, neutral banner, plain
typography and denser list cards. Text, prices, images, search, cart, checkout,
event collection and focus styles remain functional. The improvement branch
enables the existing polished visual path using the server-issued version for
`menu_redesign`; new CSS specificity limits the old styling to original users.

## Demo PR and future maintenance

The prepared snapshot initially has no remote. Its active recording setup now
uses **Harsh16Bhardwaj/releasepilot-bite-demo**, a separate GitHub repository.
Only baseline `main` is published; `efficiency/record-menu-redesign` is staged
for the owner to commit, then `npm.cmd run demo:publish` pushes it and creates
the PR there. Never push these branches to the ReleasePilot remote.
`DEMO-PR.md` in the demo supplies the review description. ReleasePilot must watch
that demo repository, verify its clean merged build, and obtain human approval.
No actual merge or release approval is performed by preparation.

Commit application bug fixes separately with `fix(bite): ...`. Reserve
`demo(bite): ...` for narrative checkpoints and `feat(bite): ...` for the actual
flag-covered redesign. Do not reset, rewrite or auto-merge either history.
If refreshing the snapshot, preserve this v1 demo and choose a new version/folder
explicitly; the preparation command deliberately refuses replacement.
