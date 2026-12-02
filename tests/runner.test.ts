import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { readFile,readdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { setTimeout as pause } from 'node:timers/promises';
import { Pool } from 'pg';
import { validateFiles,sourceHash,signTicket,verifyTicket,safeFile } from '../services/project-runner/protocol.mjs';
import { packTar,unpackSourceTar } from '../services/project-runner/tar.mjs';
import { parseProjectHost } from '../services/project-gateway/server.mjs';
async function files(){const entries:Record<string,string>={};async function walk(directory:string,prefix=''){for(const entry of await readdir(directory,{withFileTypes:true})){if(entry.isDirectory())await walk(directory+'/'+entry.name,prefix+entry.name+'/');else entries[prefix+entry.name]=await readFile(directory+'/'+entry.name,'utf8');}}await walk('templates/project');return entries;}

test('source protocol rejects host configuration, dependencies, binary data and path traversal',async()=>{
 const value=await files();assert.equal(validateFiles(value),value);
 for(const key of ['../../secret','.env','Dockerfile','frontend/../backend/x.mjs','backend/.secret.mjs','data/app.sqlite'])assert.equal(safeFile(key),false,key);
 assert.throws(()=>validateFiles({...value,'backend/x.mjs':'\0'}));
 assert.throws(()=>validateFiles({...value,'package.json':JSON.stringify({type:'module',scripts:{start:'node backend/server.mjs'},dependencies:{arbitrary:'latest'}})}));
 const reversed=Object.fromEntries(Object.entries(value).reverse());assert.equal(sourceHash(value),sourceHash(reversed));
 const before=sourceHash(value);value['backend/server.mjs']+='\n// changed backend';assert.notEqual(sourceHash(value),before);
});
test('source archives round-trip and reject link entries',async()=>{
 const value=await files();assert.deepEqual({...unpackSourceTar(packTar(value))},value);
 const archive=packTar({'backend/link.mjs':'x'});archive[156]='2'.charCodeAt(0);assert.throws(()=>unpackSourceTar(archive),/Links/);
 assert.throws(()=>unpackSourceTar(packTar({'../secret':'x'})),/Invalid archive path/);
});
test('preview tickets are scoped to project and environment and expire',()=>{
 const id=randomUUID(),other=randomUUID(),secret='preview-secret-at-least-24-characters';const ticket=signTicket(id,'preview',secret);
 assert.equal(verifyTicket(ticket,id,'preview',secret),true);assert.equal(verifyTicket(ticket,other,'preview',secret),false);assert.equal(verifyTicket(ticket,id,'published',secret),false);
 assert.equal(verifyTicket(signTicket(id,'preview',secret,Date.now()-1),id,'preview',secret),false);assert.equal(verifyTicket(ticket+'tampered',id,'preview',secret),false);
 const host='preview-'+id.replaceAll('-','')+'.projects.localhost:3334';assert.deepEqual(parseProjectHost(host,'projects.localhost:3334')?.id,id);assert.equal(parseProjectHost(host+'.evil.example','projects.localhost'),null);
});

const runner=process.env.ISOLATION_RUNNER_URL;
const control=process.env.ISOLATION_CONTROL_TOKEN!,proxy=process.env.ISOLATION_GATEWAY_TOKEN!;
async function api(route:string,input?:unknown,token=control){const response=await fetch(runner+route,{method:input===undefined?'GET':'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},...(input===undefined?{}:{body:JSON.stringify(input)})});return{response,body:await response.json()};}
async function projectRequest(id:string,env:string,pathname:string,method='GET',body?:unknown){return fetch(`${runner}/v1/proxy/${id}/${env}`,{method,headers:{Authorization:'Bearer '+proxy,'x-project-path':Buffer.from(pathname).toString('base64url'),host:'integration.project.test',...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});}
const docker=(...args:string[])=>execFileSync('docker',args,{encoding:'utf8'}).trim();

test('real Docker runtimes use distinct volumes and networks with restricted privileges and cannot reach sibling projects',{skip:!runner||!process.env.PROJECT_TEST_DATABASE_URL},async()=>{
 const pool=new Pool({connectionString:process.env.PROJECT_TEST_DATABASE_URL});
 try{
  const ids=(await pool.query("SELECT id FROM games WHERE kind='project' AND status='published' ORDER BY created_at")).rows.map(row=>row.id as string);assert.ok(ids.length>=2);
  const inspect=(id:string)=>{const matches=docker('ps','-q','--filter','label=course.managed='+process.env.ISOLATION_PREFIX,'--filter','label=course.project='+id,'--filter','label=course.environment=published','--filter','label=course.role=runtime').split('\n').filter(Boolean);assert.equal(matches.length,1);return JSON.parse(docker('inspect',matches[0]))[0];};
  const a=inspect(ids[0]),b=inspect(ids[1]);
  for(const container of[a,b]){assert.equal(container.HostConfig.ReadonlyRootfs,true);assert.equal(container.Config.User,'1000:1000');assert.ok(container.HostConfig.CapDrop.includes('ALL'));assert.ok(container.HostConfig.Memory>0);assert.ok(container.HostConfig.PidsLimit<=64);assert.equal(container.Mounts.length,2);assert.equal(container.Mounts.find((mount:{Destination:string})=>mount.Destination==='/app').RW,false);assert.equal(container.Config.Env.some((value:string)=>/^(DATABASE_URL|SESSION_SECRET|PROJECT_RUNNER_TOKEN|PROJECT_GATEWAY_TOKEN|OPENAI_API_KEY)=/.test(value)),false);}
  assert.notEqual(a.Mounts.find((v:{Destination:string})=>v.Destination==='/data').Name,b.Mounts.find((v:{Destination:string})=>v.Destination==='/data').Name);
  const networkA=Object.keys(a.NetworkSettings.Networks)[0],networkB=Object.keys(b.NetworkSettings.Networks)[0];assert.notEqual(networkA,networkB);
  assert.equal(JSON.parse(docker('network','inspect',networkA))[0].Internal,true);
  const bAddress=b.NetworkSettings.Networks[networkB].IPAddress;
  const probe=await projectRequest(ids[0],'published','/api/probe?host='+encodeURIComponent(bAddress));assert.equal((await probe.json()).reachable,false);
  const auth=await api(`/v1/status/${ids[0]}/published`,undefined,proxy);assert.equal(auth.response.status,401);
  assert.equal((await api(`/v1/status/${ids[0]}/published`,undefined,'wrong')).response.status,401);
 }finally{await pool.end();}
});

test('failed builds and failed startup migrations preserve the last healthy app and its SQLite data; prepared deployments can roll back',{skip:!runner},async()=>{
 const id=randomUUID(),value=await files();value['backend/server.mjs']=await readFile('tests/fixtures/isolated-server.mjs','utf8');
 const deployed=await api(`/v1/deploy/${id}/published`,{revision:1,files:value});assert.equal(deployed.response.status,200,JSON.stringify(deployed.body));assert.equal(deployed.body.enabled,false);
 assert.equal((await projectRequest(id,'published','/api/value')).status,503);
 docker('network','disconnect',`${process.env.ISOLATION_PREFIX}-${id}-published-network`,process.env.ISOLATION_RUNNER_ID!);
 await api(`/v1/activate/${id}/published`,{});
 assert.equal((await projectRequest(id,'published','/api/value')).status,503);
 await api(`/v1/finalize/${id}/published`,{});
 assert.equal((await projectRequest(id,'published','/api/value','POST',{value:'preserve-me'})).status,200);
 const syntax={...value,'backend/server.mjs':value['backend/server.mjs']+'\nthis is invalid javascript !'};
 assert.equal((await api(`/v1/deploy/${id}/published`,{revision:2,files:syntax})).response.status,422);
 assert.equal((await(await projectRequest(id,'published','/api/value')).json()).value,'preserve-me');
 const broken={...value,'backend/server.mjs':value['backend/server.mjs']+"\ndb().exec('DELETE FROM state');throw new Error('Deliberately failed startup');"};
 assert.equal((await api(`/v1/deploy/${id}/published`,{revision:2,files:broken})).response.status,422);
 assert.equal((await(await projectRequest(id,'published','/api/value')).json()).value,'preserve-me');
 const changed={...value,'backend/server.mjs':value['backend/server.mjs']+"\ndb().prepare('UPDATE state SET value=?').run('candidate-data');"};
 const staged=await api(`/v1/deploy/${id}/published`,{revision:2,files:changed});assert.equal(staged.response.status,200,JSON.stringify(staged.body));
 assert.equal((await projectRequest(id,'published','/api/value')).status,503);
 docker('network','disconnect',`${process.env.ISOLATION_PREFIX}-${id}-published-network`,process.env.ISOLATION_RUNNER_ID!);
 const rollback=await api(`/v1/abort/${id}/published`,{});assert.equal(rollback.response.status,200,JSON.stringify(rollback.body));
 assert.equal((await(await projectRequest(id,'published','/api/value')).json()).value,'preserve-me');
});

test('runner restarts retain deployment metadata and persistent project data',{skip:!runner||!process.env.ISOLATION_RUNNER_ID||!process.env.PROJECT_TEST_DATABASE_URL},async()=>{
 const pool=new Pool({connectionString:process.env.PROJECT_TEST_DATABASE_URL});
 try{
  const id=(await pool.query("SELECT id FROM games WHERE kind='project' AND status='published' ORDER BY created_at LIMIT 1")).rows[0].id;
  const before=await(await projectRequest(id,'published','/api/value')).json();
  docker('restart',process.env.ISOLATION_RUNNER_ID!);
  let healthy=false;
  for(let attempt=0;attempt<200;attempt++){try{if((await fetch(runner+'/healthz')).ok){healthy=true;break;}}catch{}await pause(100);}
  assert.equal(healthy,true,'Runner should become healthy after restarting on its fixed test port');
  const after=await(await projectRequest(id,'published','/api/value')).json();assert.equal(after.value,before.value);
 }finally{await pool.end();}
});
