import {test}from'node:test';
import assert from'node:assert/strict';
import{allowedDeploymentPath}from'../src/local-deploy.js';
test('approved local app export excludes scripts hooks credentials config and symlinks',()=>{
 for(const path of ['src/bite/server.ts','apps/bite/src/App.tsx','apps/bite/src/style.css','apps/bite/public/food/pizza.jpg'])assert.equal(allowedDeploymentPath(path,'100644'),true);
 for(const path of ['.env','package.json','vite.config.ts','scripts/postinstall.js','apps/bite/src/../../.env','src/credentials.ts'])assert.equal(allowedDeploymentPath(path,'100644'),false);
 assert.equal(allowedDeploymentPath('apps/bite/src/App.tsx','120000'),false);
});
