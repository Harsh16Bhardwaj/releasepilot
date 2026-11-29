# Vercel review deployment

This standalone static deployment contains a sanitized snapshot of the real local
dashboard, not a cloud-hosted autonomous controller. The capture time and simulated
traffic are labelled. Approval, merge, deployment and traffic controls remain local.
No credentials or local databases are uploaded. It does not depend on a tunnel or
on the laptop staying awake after deployment.

Refresh and deploy from D:\ps5:

```powershell
node scripts/public-demo/export-vercel.mjs
vercel.cmd --cwd deployments/vercel-demo --prod --yes
```
