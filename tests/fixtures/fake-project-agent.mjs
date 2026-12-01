// Deterministic integration-test substitute for a paid model call. It executes
// in exactly the same isolated source/history container as the real agent.
import { readFile,writeFile,mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const input=JSON.parse(await readFile('/workspace/.agent-request.json','utf8'));
if(!input.prompt.includes('school management SaaS')||!input.prompt.includes('ISOLATED FULL-STACK'))throw new Error('Missing school system policy');
if(input.prompt.includes('[integration-delay]'))await new Promise(resolve=>setTimeout(resolve,900));
await mkdir('/workspace/backend',{recursive:true});
await writeFile('/workspace/backend/identity.mjs','export const projectIsIndependent = true;');
if(input.prompt.includes('[integration-invalid]'))await writeFile('/workspace/backend/broken-test.mjs','this is invalid JavaScript ***');
await writeFile('/workspace/backend/server.mjs',(await readFile('/runner/fixture-server.mjs','utf8'))+'\n// turn '+createHash('sha256').update(input.prompt).digest('hex')+'\n');
await writeFile('/workspace/frontend/index.html','<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>Course management SaaS</title></head><body><h1>Course management SaaS</h1></body></html>');
console.log(JSON.stringify({type:'session',sessionId:'integration-thread'}));
console.log(JSON.stringify({type:'files',paths:['frontend/index.html','backend/server.mjs']}));
console.log(JSON.stringify({type:'assistant',message:'Built independent frontend and backend source.'}));
