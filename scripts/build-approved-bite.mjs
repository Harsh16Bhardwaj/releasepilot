// Trusted build entrypoint: never load PR-supplied Vite config or npm scripts.
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve, join } from 'node:path';
import { writeFileSync, mkdirSync } from 'node:fs';
const [directory, commit] = process.argv.slice(2);
if(!directory||!/^[a-f0-9]{40}$/.test(commit||''))throw Error('Approved directory and merged SHA required');
await build({configFile:false,envFile:false,root:resolve(directory,'apps/bite'),plugins:[react()],
 build:{outDir:resolve(directory,'dist/bite'),emptyOutDir:true},logLevel:'warn'});
mkdirSync(join(directory,'dist/bite'),{recursive:true});
writeFileSync(join(directory,'dist/bite/build.json'),JSON.stringify({commit,dirty:false,mode:'production',builtAt:new Date().toISOString()}));
