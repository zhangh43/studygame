import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createRunner} from '../services/project-runner/server.mjs';

const delay=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(check:()=>boolean){const end=Date.now()+2500;while(!check()){if(Date.now()>end)throw new Error('Runner did not settle');await delay(5);}}

test('runner sends headers and heartbeats while queued or silent, and cancels disconnected controller work',async()=>{
 const stateDir=await mkdtemp(join(tmpdir(),'runner-stream-'));
 const started:string[]=[],cancelled:string[]=[];
 const lifecycle={stateDir,prefix:'test',async load(){},async generate(id:string,_body:unknown,emit:(event:unknown)=>void,signal:AbortSignal){
  started.push(id);
  await new Promise<void>((resolve,reject)=>{
   signal.addEventListener('abort',()=>{cancelled.push(id);reject(signal.reason);},{once:true});
  });
  emit({type:'done'});
 }};
 const token='controller-test-token-at-least-24-chars';
 const {server}=await createRunner({lifecycle,controlToken:token,gatewayToken:'gateway-test-token-at-least-24-chars',generationConcurrency:1,buildConcurrency:1,heartbeatIntervalMs:20});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const address=server.address();assert.ok(address&&typeof address!=='string');
 const controllers:AbortController[]=[];
 const begin=async(id:string)=>{
  const abort=new AbortController();controllers.push(abort);
  const response=await fetch(`http://127.0.0.1:${address.port}/v1/generate/${id}`,{method:'POST',headers:{authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:'{}',signal:abort.signal});
  assert.equal(response.status,200);const reader=response.body!.getReader();return {abort,reader};
 };
 try{
  const first=randomUUID(),second=randomUUID(),third=randomUUID();
  const a=await begin(first);await until(()=>started.includes(first));
  const b=await begin(second);assert.deepEqual(started,[first]);
  let queued='';
  while(!queued.includes('heartbeat')){const next=await b.reader.read();queued+=new TextDecoder().decode(next.value);}
  assert.match(queued,/Waiting for an available coding slot/);assert.deepEqual(started,[first]);
  let running='';while(!running.includes('heartbeat')){const next=await a.reader.read();running+=new TextDecoder().decode(next.value);}
  b.abort.abort();await delay(50);assert.equal(started.includes(second),false);
  a.abort.abort();await until(()=>cancelled.includes(first));
  const c=await begin(third);await until(()=>started.includes(third));
  c.abort.abort();await until(()=>cancelled.includes(third));
  assert.deepEqual(started,[first,third]);
 }finally{
  for(const abort of controllers)abort.abort();
  server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));
  await rm(stateDir,{recursive:true,force:true});
 }
});

test('busy model generation cannot starve deployment; cancelled queued builds never execute',async()=>{
 const stateDir=await mkdtemp(join(tmpdir(),'runner-queues-'));
 const generated:string[]=[],deployed:string[]=[];
 let finishBuild:()=>void=()=>{};
 const held=randomUUID(),cancelled=randomUUID(),next=randomUUID();
 const lifecycle={stateDir,prefix:'test',async load(){},
  async generate(id:string,_body:unknown,_emit:unknown,signal:AbortSignal){generated.push(id);await new Promise<void>((_resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));},
  async deploy(id:string,_env:string,revision:number,_files:unknown,signal:AbortSignal){
   signal.throwIfAborted();deployed.push(id);
   if(id===held)await new Promise<void>(resolve=>{finishBuild=resolve;});
   signal.throwIfAborted();return {hash:id,revision,pending:true};
  },async abortPrepared(){},
 };
 const token='controller-test-token-at-least-24-chars',gatewayToken='gateway-test-token-at-least-24-chars';
 const {server}=await createRunner({lifecycle,controlToken:token,gatewayToken,generationConcurrency:1,buildConcurrency:1,heartbeatIntervalMs:20});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const address=server.address();assert.ok(address&&typeof address!=='string');const base=`http://127.0.0.1:${address.port}`;
 const controllers:AbortController[]=[];
 const request=(route:string,body:unknown,abort?:AbortController)=>fetch(base+route,{method:'POST',headers:{authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify(body),signal:abort?.signal});
 const queues=async()=>{const response=await fetch(base+'/v1/queues',{headers:{authorization:`Bearer ${token}`}});assert.equal(response.status,200);return response.json();};
 try{
  assert.equal((await fetch(base+'/v1/queues')).status,401);
  assert.equal((await fetch(base+'/v1/queues',{headers:{authorization:`Bearer ${gatewayToken}`}})).status,401);
  const readers=[];
  for(let i=0;i<2;i++){const abort=new AbortController();controllers.push(abort);const response=await request('/v1/generate/'+randomUUID(),{},abort);const reader=response.body!.getReader();readers.push(reader);await reader.read();}
  await until(()=>generated.length===1);
  assert.equal((await queues()).generation.pending,1);
  const first=request('/v1/deploy/'+held+'/preview',{revision:1,files:{}});
  await until(()=>deployed.includes(held));
  const busy=await request('/v1/deploy/'+randomUUID()+'/preview',{revision:1,files:{},waitForSlot:false});
  assert.equal(busy.status,429);assert.equal((await busy.json()).code,'BUILD_BUSY');
  assert.equal((await queues()).build.pending,0);
  const abort=new AbortController();controllers.push(abort);
  const discarded=request('/v1/deploy/'+cancelled+'/preview',{revision:1,files:{}},abort).catch(()=>null);
  const third=request('/v1/deploy/'+next+'/preview',{revision:1,files:{}});
  let snapshot=await queues();const deadline=Date.now()+2500;
  while(snapshot.build.pending!==2&&Date.now()<deadline){await delay(5);snapshot=await queues();}
  assert.equal(snapshot.build.active,1);assert.equal(snapshot.build.pending,2);
  abort.abort();await discarded;await delay(30);
  assert.equal((await queues()).build.pending,1);
  finishBuild();assert.equal((await first).status,200);assert.equal((await third).status,200);
  assert.deepEqual(deployed,[held,next]);
  snapshot=await queues();assert.equal(snapshot.build.active,0);assert.equal(snapshot.generation.active,1,JSON.stringify(snapshot));assert.equal(snapshot.generation.pending,1);
  for(const reader of readers)void reader.cancel().catch(()=>{});
 }finally{
  finishBuild();for(const abort of controllers)abort.abort();server.closeAllConnections();
  await new Promise<void>(resolve=>server.close(()=>resolve()));await rm(stateDir,{recursive:true,force:true});
 }
});

test('both queues admit 40 simultaneous jobs and reject settings above 40',async()=>{
 const stateDir=await mkdtemp(join(tmpdir(),'runner-forty-'));
 let activeGenerations=0,activeBuilds=0;
 const finishBuilds:Array<()=>void>=[];
 const lifecycle={stateDir,prefix:'test',async load(){},
  async generate(_id:string,_body:unknown,_emit:unknown,signal:AbortSignal){
   activeGenerations++;
   try{await new Promise<void>((_resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));}
   finally{activeGenerations--;}
  },
  async deploy(id:string,_env:string,revision:number,_files:unknown,signal:AbortSignal){
   activeBuilds++;
   try{await new Promise<void>((resolve,reject)=>{finishBuilds.push(resolve);signal.addEventListener('abort',()=>reject(signal.reason),{once:true});});signal.throwIfAborted();return{hash:id,revision,pending:true};}
   finally{activeBuilds--;}
  },async abortPrepared(){},
 };
 const options={lifecycle,controlToken:'controller-test-token-at-least-24-chars',gatewayToken:'gateway-test-token-at-least-24-chars',generationConcurrency:40,buildConcurrency:40,heartbeatIntervalMs:100};
 for(const key of ['generationConcurrency','buildConcurrency']){
  for(const invalid of [0,41,80,1.5])await assert.rejects(createRunner({...options,[key]:invalid}),/concurrency must be 1–40/);
 }
 const {server}=await createRunner(options);
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const address=server.address();assert.ok(address&&typeof address!=='string');const base=`http://127.0.0.1:${address.port}`;
 const controllers:AbortController[]=[],readers:ReadableStreamDefaultReader<Uint8Array>[]=[],buildRequests:Promise<Response|null>[]=[];
 const request=(route:string,body:unknown)=>{const abort=new AbortController();controllers.push(abort);return fetch(base+route,{method:'POST',headers:{authorization:`Bearer ${options.controlToken}`,'Content-Type':'application/json'},body:JSON.stringify(body),signal:abort.signal});};
 try{
  await Promise.all(Array.from({length:40},async()=>{const response=await request('/v1/generate/'+randomUUID(),{});assert.equal(response.status,200);const reader=response.body!.getReader();readers.push(reader);await reader.read();}));
  for(let i=0;i<40;i++)buildRequests.push(request('/v1/deploy/'+randomUUID()+'/preview',{revision:1,files:{}}).catch(()=>null));
  await until(()=>activeGenerations===40&&activeBuilds===40);
  const response=await fetch(base+'/v1/queues',{headers:{authorization:`Bearer ${options.controlToken}`}});
  const snapshot=await response.json();
  assert.deepEqual([snapshot.generation.limit,snapshot.generation.active,snapshot.generation.pending],[40,40,0]);
  assert.deepEqual([snapshot.build.limit,snapshot.build.active,snapshot.build.pending],[40,40,0]);
  for(const finish of finishBuilds)finish();
  for(const result of await Promise.all(buildRequests))assert.equal(result?.status,200);
 }finally{
  for(const finish of finishBuilds)finish();
  for(const abort of controllers)abort.abort();
  for(const reader of readers)void reader.cancel().catch(()=>{});
  await Promise.allSettled(buildRequests);server.closeAllConnections();
  await new Promise<void>(resolve=>server.close(()=>resolve()));await rm(stateDir,{recursive:true,force:true});
 }
});
