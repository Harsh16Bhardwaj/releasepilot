# Draft rehearsal — do not merge

This isolated demonstration change refreshes the Bite menu presentation for all
visitors. It intentionally has a release-safety gap for ReleasePilot to detect:
the visual rendering ignores the server-issued version. The original fallback
must remain available before any exposure.

The agent should inspect the actual code, create a reviewable stacked repair PR,
and clearly report checks performed and checks still pending. It must not merge
this draft, grant itself rollout permission or expose any live feature.

Menu data, prices, ordering and the existing SQLite metrics pipeline are unchanged.
This is a separate rehearsal branch; the owner's staged recording branch and
project implementation history remain untouched. All traffic is simulated.
