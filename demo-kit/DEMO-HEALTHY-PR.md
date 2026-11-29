# Healthy rollout case

The redesigned menu uses the server-issued `menu_redesign` version. Original users
retain the plain menu; disabling the flag restores that path. Menu data, prices,
ordering and identity assignment are unchanged.

The metrics API gains backwards-compatible engaged-session and observed active-time
fields. Stage metadata is read-only and server-issued, so the independent simulator
can wait for the actual approved stage instead of guessing from exposure alone.
There is no database migration, new dependency or management credential in this PR.

Demo policy: 3%, 8%, 20%, 45%, 75%, 100%; observe at least 30 seconds per stage.
Use the simulation preset and choose metrics/thresholds on the job card. The healthy
workload uses actual Flag assignments and about 10 total application requests/sec,
with declared treatment oversampling for small cohorts. It is simulated evidence,
not a claim about real users or statistical confidence.

Trusted local TypeScript and clean production build pass in preparation. Human
review/merge, exact clean merged deployment, fresh baseline and separate progression
and rollback permissions are still required. A timer alone never authorizes a stage.
