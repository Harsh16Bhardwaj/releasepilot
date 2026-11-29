---
name: pr-analysis
description: Classify a PR's release impact and identify feature flags and fallback paths from supplied source evidence.
---

Inspect every supplied changed-file patch and relevant head file. If context is incomplete, block rather than claim complete review. Distinguish no_release_needed, progressive_rollout, needs_flag and blocked. A flag mention alone does not prove safe gating: locate both branches and the fallback. Evidence must quote an exact head-revision line. Explain affected users without invented usage numbers. Output the analysis schema with uncertainties and release notes.

Also return monitoring with availableMetrics, missingMetrics and summary for
cartRate, checkoutRate, bounceRate, p95Latency, errorRate, engagementRate and
avgActiveSeconds. Engagement is the share of completed sessions with interaction;
active time must use observed activity timestamps, never an assumed duration.
Follow events from
the changed user flow to collection and aggregation in supplied head/supporting
source. A metric name or dead handler alone does not prove working instrumentation.
Cite the relevant source in normal evidence. Mark absent paths as missing and
incomplete dependency context as an uncertainty; do not claim absent runtime
telemetry from source inspection alone. Runtime freshness is checked separately.
If user-facing behavior lacks a safe flag/fallback, use needs_flag. Do not silently
approve it. The separate repair worker can prepare a reviewable stacked PR for
that gap; this analysis role still cannot write code, grant permissions or run tools.

Backwards-compatible, read-only telemetry fields can be a deployment prerequisite
for an otherwise flag-covered presentation release; inspect their actual behavior.
Do not label irreversible schema/auth/business changes safe merely because a flag
exists. All changed user-visible behavior still needs a genuine original fallback.
