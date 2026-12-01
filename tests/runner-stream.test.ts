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
 const {server}=await createRunner({lifecycle,controlToken:token,gatewayToken:'gateway-test-token-at-least-24-chars',buildConcurrency:1,heartbeatIntervalMs:20});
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
