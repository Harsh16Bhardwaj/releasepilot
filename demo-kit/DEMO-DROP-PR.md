# Engagement regression case

This builds on the healthy menu change. Treatment users get a larger promotion
and less item description; original users remain unchanged behind `menu_redesign`.
Backend ordering, pricing, identity assignment and event collection are unchanged.

For the controlled demonstration select the **stage-drop** workload. It behaves
normally at 3% and 8%. At 20% and above, simulated treatment visitors interact less
and leave earlier, using real timed HTTP activity rather than backdated metrics.
The evaluator does not receive scenario settings or a forced verdict.

Suggested metrics to choose during recording:
- Engaged-session rate: pause on an adverse difference of 20 percentage points.
- Average active time: pause on an adverse difference of 2 seconds.

Stages: 3%, 8%, 20%, 45%, 75%, 100%, with 30-second observation windows. The small
sample preset is simulation-only and requires one qualifying adverse window.
An incident should identify the failed metric, samples, values, threshold and
stage. Restoration happens only if the owner explicitly authorized rollback.

Merge/deploy the healthy case first. Both PRs target main; after the first merge
this PR's remaining change is the treatment layout experiment. Trusted local
TypeScript/build checks pass in preparation. No merge or release is authorized here.
