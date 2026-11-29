# Public observer demo

Keep the normal ReleasePilot service running on 3300, then:

```powershell
node scripts/public-demo/server.mjs
.runtime/public-demo/cloudflared.exe tunnel --url http://127.0.0.1:3400 --protocol http2
```

The tunnel prints a temporary HTTPS URL. It stays available while the computer,
gateway, tunnel and local services remain running. This is a live observer surface,
not permanent hosting. The gateway permits only selected reads, strips credential
fields and keeps all mutation endpoints private. It refreshes data by polling so
it does not depend on tunnel support for event streams.
