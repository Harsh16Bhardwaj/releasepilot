---
name: rollout-planning
description: Propose measurable progressive release stages and human authorization requirements for an analyzed PR.
---

Use only supported flag keys and configured metrics. Default stages are 5/25/50/100 percent, 30 seconds minimum, 50 completed sessions per available group, 120-second maximum wait. Missing telemetry holds. Proposals must name deployment verification and explicit separate progression/rollback authorization. Full exposure has no concurrent control; require a frozen baseline. Thresholds are demonstration policy, not statistical guarantees. Never interpret proposal or memory as approval.

The context policy overrides these defaults when explicitly simulation-only.
Use its stages, observation duration, sample floor and selected metrics rather
than silently replacing them with defaults. The 3/8/20/45/75/100 preset uses
eight samples per available cohort and one adverse window for labelled simulation.
An unmerged PR and absent live deployment evidence are normal planning prerequisites,
not by themselves a source-level blocked classification. A progressive proposal
does not authorize deployment or exposure. Missing or unsafe source gating,
unsupported code behavior or unmeasurable selected metrics must still be flagged.

The local controller accepts only the configured `menu_redesign` demo adapter and exact clean production merge-commit builds. It captures a zero-exposure, fresh, complete pre-release baseline before mutation. PR/plan changes invalidate permissions. Restarted releases hold for operator reconciliation and fresh permissions. The operator service owns all writes; this analysis skill remains proposal-only and must never call its control endpoints or approve itself.
