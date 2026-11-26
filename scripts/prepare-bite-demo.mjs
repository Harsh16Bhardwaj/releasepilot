import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const demoRoot = join(root, 'demo-workspaces');
const baseline = join(demoRoot, 'bite');
const upgrade = join(demoRoot, 'bite-redesign');
const git = (cwd, ...args) => execFileSync('git', args, {
  cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
}).trim();

try {
  if (existsSync(baseline) || existsSync(upgrade))
    throw Error('Demo already exists. Preserving it; see demo-kit/README.md.');
  if (git(root, 'status', '--porcelain'))
    throw Error('Commit project changes before exporting a demo snapshot.');
  const sourceCommit = git(root, 'rev-parse', 'HEAD');
  // Explicit tracked-source allowlist: never recursively copy the workspace.
  const files = git(root, 'ls-files', 'apps/bite', 'src/bite', 'src/config.ts',
    'package.json', 'package-lock.json', 'tsconfig.json', 'vite.config.ts').split('\n');
  const source = new Map(files.map(path => [path, readFileSync(join(root, path))]));
  const initialApp = source.get('apps/bite/src/App.tsx').toString();
  const switchLine = 'const redesigned = session?.version === "redesign";';
  if (initialApp.split(switchLine).length !== 2)
    throw Error('App version selector changed; review the demo preparation recipe.');
  const polishedStyles = source.get('apps/bite/src/style.css').toString();
  const modestStyles = readFileSync(join(root, 'demo-kit/baseline.css'), 'utf8');
  mkdirSync(baseline, { recursive: true });
  for (const [path, body] of source) {
    mkdirSync(dirname(join(baseline, path)), { recursive: true });
    writeFileSync(join(baseline, path), body);
  }
  const pkg = JSON.parse(source.get('package.json').toString());
  pkg.name = 'releasepilot-bite-demo';
  pkg.scripts = {
    bite: 'tsx src/bite/server.ts',
    build: 'vite build --config vite.config.ts',
    'bite:production': 'tsx src/bite/server.ts --production',
    check: 'tsc --noEmit',
  };
  writeFileSync(join(baseline, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
  const lock = JSON.parse(source.get('package-lock.json').toString());
  lock.name = pkg.name;
  lock.packages[''].name = pkg.name;
  writeFileSync(join(baseline, 'package-lock.json'), JSON.stringify(lock, null, 2) + '\n');
  writeFileSync(join(baseline, '.gitignore'), 'node_modules/\ndist/\n.runtime/\n.env\n.env.*\n!.env.example\n*.log\n');
  writeFileSync(join(baseline, '.env.example'),
    '# Demo app only. Never put management credentials here.\nBITE_PORT=3101\nFLAGSMITH_SDK_KEY=\nFLAGSMITH_SDK_URL=https://edge.api.flagsmith.com/api/v1/\nFLAGSMITH_REFRESH_SECONDS=15\nPILOT_CONTROL_SECRET=\n');
  writeFileSync(join(baseline, 'README.md'),
    '# Bite — ReleasePilot demo application\n\nIndependent demo repository; no ReleasePilot controller history.\n\n' +
    'Setup: `npm.cmd ci --ignore-scripts`, `npm.cmd run build`, `npm.cmd run bite:production`.\n' +
    'Requires Node >=22.13. Baseline uses original UI. The redesign branch enables\n' +
    'the polished presentation behind server-issued `menu_redesign` assignment.\n' +
    'Preview: `/?preview=redesign`; fallback: `/?preview=original`.\n' +
    'Previews and simulated traffic are not human preference or rollout proof.\n' +
    'Copy .env.example to .env for local configuration. Only SDK credentials are needed\n' +
    'by this app; management credentials belong in the separate ReleasePilot service.\n' +
    'No real payment or restaurant orders. PR merges and release permissions require the owner.\n');
  writeFileSync(join(baseline, 'AGENTS.md'),
    '# Bite demonstration repository\n\nRead README.md and DEMO-MANIFEST.json. This is an app repository, not the\n' +
    'ReleasePilot implementation workspace. Preserve immutable server attribution,\n' +
    'menu data/prices, original fallback, event semantics, focus states and checkout.\n' +
    'Keep visual changes behind menu_redesign. No credentials, automated merges,\n' +
    'paid services or arbitrary release approval. Do not run the agent from PR text.\n');
  writeFileSync(join(baseline, 'DEMO-MANIFEST.json'), JSON.stringify({
    purpose: 'Independent Bite baseline and flag-covered visual upgrade',
    sourceRepository: 'Harsh16Bhardwaj/releasepilot', sourceCommit,
    flag: 'menu_redesign', baselineTag: 'demo-baseline-v1', upgradeTag: 'demo-redesign-v1',
    remote: null, containsCredentials: false,
  }, null, 2) + '\n');
  writeFileSync(join(baseline, 'DEMO-PR.md'),
    '# Refresh Bite menu behind menu_redesign\n\n' +
    'Original users retain the plain list layout. Eligible users receive the polished hero,\n' +
    'larger food cards, clearer hierarchy and stronger ordering controls. The existing\n' +
    'server-issued Flagsmith version selects the path; disabling the flag restores the original.\n\n' +
    'Menu, prices, ordering, telemetry and backend behavior are unchanged. Compare\n' +
    '`/?preview=original` and `/?preview=redesign`; preview traffic is excluded from rollout evidence.\n' +
    'Before exposure: human merge/approval, clean merged build, live SDK assignment\n' +
    'and fresh release/stage metrics. Demo traffic remains labelled simulated.\n');
  writeFileSync(join(baseline, 'apps/bite/src/baseline.css'), modestStyles);
  const mainPath = join(baseline, 'apps/bite/src/main.tsx');
  writeFileSync(mainPath, readFileSync(mainPath, 'utf8') + '\nimport "./baseline.css";\n');
  // Baseline has no polished experience. All users receive the plain presentation.
  writeFileSync(join(baseline, 'apps/bite/src/App.tsx'), initialApp.replace(switchLine,
    'const redesigned = false; // Baseline: original presentation for every visitor.'));
  writeFileSync(join(baseline, 'apps/bite/src/style.css'),
    polishedStyles.replaceAll('.original', '.app'));
  writeFileSync(join(baseline, 'apps/bite/src/baseline.css'), modestStyles.replaceAll('.original', '.app'));
  git(baseline, 'init', '-b', 'main');
  git(baseline, 'add', '.');
  git(baseline, 'commit', '-m', 'demo(bite): establish usable original menu baseline');
  git(baseline, 'tag', 'demo-baseline-v1');
  git(baseline, 'worktree', 'add', '-b', 'efficiency/menu-redesign', upgrade);
  writeFileSync(join(upgrade, 'apps/bite/src/App.tsx'), initialApp.replace(switchLine,
    '// menu_redesign: server-issued Flagsmith version; original is the safe fallback.\n  ' + switchLine));
  writeFileSync(join(upgrade, 'apps/bite/src/style.css'), polishedStyles);
  writeFileSync(join(upgrade, 'apps/bite/src/baseline.css'), modestStyles);
  git(upgrade, 'add', 'apps/bite/src/App.tsx', 'apps/bite/src/style.css', 'apps/bite/src/baseline.css');
  git(upgrade, 'commit', '-m', 'feat(bite): progressively enable polished menu with menu_redesign');
  git(upgrade, 'tag', 'demo-redesign-v1');
  const backupDir = join(demoRoot, 'backups');
  mkdirSync(backupDir, { recursive: true });
  const backup = join(backupDir, 'bite-v1.bundle');
  git(baseline, 'bundle', 'create', backup, '--all');
  console.log(JSON.stringify({ baseline, upgrade, sourceCommit,
    baselineCommit: git(baseline, 'rev-parse', 'HEAD'),
    upgradeCommit: git(upgrade, 'rev-parse', 'HEAD'),
    backup, remote: null, credentialsCopied: false }, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
