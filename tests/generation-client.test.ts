import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { GenerationClient } from '../src/lib/generation-client';
import type { GenerationSnapshot } from '../src/lib/generation-types';

const delay=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(check:()=>boolean){const end=Date.now()+2500;while(!check()){if(Date.now()>end)throw new Error('State did not settle');await delay(5);}}
function fixture(mode:'disconnect'|'truncated'|'lost-before'|'lost-after'|'reject'|'never-received'='disconnect'){
 const game={id:randomUUID(),title:'School',status:'draft' as const,publicSlug:'school',draftRevision:0,publishedRevision:null};
 const database:GenerationSnapshot={game,messages:[],job:null};
 const posts:Array<{message:string;requestId:string}>=[];let offline=false;
 const accept=(request:{message:string;requestId:string})=>{
  if(database.job?.id===request.requestId)return;
  database.job={id:request.requestId,status:'running',createdAt:new Date().toISOString(),finishedAt:null,progress:'Codex is working',heartbeatAt:new Date().toISOString(),error:null};
  database.messages.push({id:'1',role:'user',content:request.message,createdAt:new Date().toISOString()});
 };
 const transport:typeof fetch=async(input,init)=>{
  const url=new URL(String(input),'http://platform');
  if(url.pathname.endsWith('/generation')){
   if(offline)throw new TypeError('Status connection unavailable');
   const requested=url.searchParams.get('jobId');
   return Response.json({...database,job:requested&&requested!==database.job?.id?null:database.job});
  }
  const request=JSON.parse(String(init?.body));posts.push(request);
  if(mode==='reject')return Response.json({error:'Message is required.'},{status:400});
  if(mode==='never-received'||mode==='lost-before'&&posts.length===1)throw new TypeError('Request connection lost');
  accept(request);
  if(mode==='lost-after')throw new TypeError('Response headers lost');
  if(mode==='disconnect'){
   return new Response(new ReadableStream({start(controller){controller.enqueue(new TextEncoder().encode('data: {"type":"activity","message":"Codex is working"}\n\n'));queueMicrotask(()=>controller.error(new TypeError('Stream timed out')));}}));
  }
  return new Response('data: {"type":"activity","message":"Codex is working"}\n\n');
 };
 const client=new GenerationClient(game,[],{fetch:transport,pollMs:8,idleMs:15,retryMs:5,requestTimeoutMs:1000});
 const complete=(status:'succeeded'|'failed'='succeeded')=>{
  assert.ok(database.job);database.job.status=status;database.job.finishedAt=new Date().toISOString();
  if(status==='succeeded'){
   database.game={...database.game,draftRevision:database.game.draftRevision+1};
   database.messages.push({id:'2',role:'assistant',content:'Persisted completion',createdAt:new Date().toISOString()});
  }else database.job.error='Generation failed. Reference: '+randomUUID();
 };
 return {client,database,posts,accept,complete,setOffline:(value:boolean)=>{offline=value;}};
}

test('an interrupted chat stream stays busy without a false failure and restores the saved result/preview',async()=>{
 const f=fixture();const phases:string[]=[];f.client.subscribe(()=>phases.push(f.client.getSnapshot().phase));f.client.start();
 try{
  await until(()=>!f.client.getSnapshot().busy);await f.client.send('Build courses');
  await until(()=>f.client.getSnapshot().background&&f.database.job?.status==='running');
  assert.equal(f.client.getSnapshot().error,null);assert.equal(f.client.getSnapshot().busy,true);assert.equal(f.client.getSnapshot().messages.filter(m=>m.role==='assistant').length,0);
  f.complete();f.client.refresh();await until(()=>f.client.getSnapshot().game.draftRevision===1);
  assert.equal(f.client.getSnapshot().busy,false);assert.equal(f.client.getSnapshot().messages.filter(m=>m.role==='assistant').length,1);assert.equal(f.client.getSnapshot().previewVersion,1);assert.equal(phases.includes('failed'),false);assert.equal(f.posts.length,1);
 }finally{f.client.stop();}
});

test('a clean but truncated SSE response is not reported as success',async()=>{
 const f=fixture('truncated');f.client.start();
 try{await until(()=>!f.client.getSnapshot().busy);await f.client.send('Build attendance');await delay(20);
  assert.equal(f.client.getSnapshot().busy,true);assert.equal(f.client.getSnapshot().game.draftRevision,0);assert.equal(f.client.getSnapshot().error,null);assert.equal(f.client.getSnapshot().messages.some(m=>m.role==='assistant'),false);
  f.complete();f.client.refresh();await until(()=>!f.client.getSnapshot().busy);assert.equal(f.client.getSnapshot().game.draftRevision,1);
 }finally{f.client.stop();}
});

test('a lost POST response is recovered by its known job id without submitting another generation',async()=>{
 const f=fixture('lost-after');f.client.start();
 try{await until(()=>!f.client.getSnapshot().busy);await f.client.send('Build a roster');await until(()=>f.client.getSnapshot().phase==='running');await delay(30);
  assert.equal(f.posts.length,1);assert.equal(f.client.getSnapshot().error,null);f.complete();f.client.refresh();await until(()=>!f.client.getSnapshot().busy);assert.equal(f.client.getSnapshot().messages.length,2);
 }finally{f.client.stop();}
});

test('a request lost before delivery retries with the same idempotency id and creates only one job/message',async()=>{
 const f=fixture('lost-before');f.client.start();
 try{await until(()=>!f.client.getSnapshot().busy);await f.client.send('Create surveys');await until(()=>f.posts.length===2&&f.database.job?.status==='running');
  assert.equal(new Set(f.posts.map(post=>post.requestId)).size,1);assert.equal(f.database.messages.length,1);assert.match(f.posts[0].requestId,/^[0-9a-f-]{36}$/);
  f.complete();f.client.refresh();await until(()=>!f.client.getSnapshot().busy);assert.equal(f.client.getSnapshot().error,null);
 }finally{f.client.stop();}
});

test('page reload discovers an already running job and restores its eventual completion without POST',async()=>{
 const f=fixture();f.accept({message:'An existing request',requestId:randomUUID()});f.client.start();
 try{await until(()=>f.client.getSnapshot().phase==='running');assert.equal(f.client.getSnapshot().busy,true);f.complete();f.client.refresh();await until(()=>!f.client.getSnapshot().busy);assert.equal(f.posts.length,0);assert.equal(f.client.getSnapshot().game.draftRevision,1);assert.equal(f.client.getSnapshot().messages.length,2);
 }finally{f.client.stop();}
});

test('a status outage never becomes a generation failure; only a persisted failed job does',async()=>{
 const f=fixture('truncated');f.client.start();
 try{await until(()=>!f.client.getSnapshot().busy);await f.client.send('Build reports');f.setOffline(true);f.client.refresh();await until(()=>f.client.getSnapshot().phase==='reconnecting');
  assert.equal(f.client.getSnapshot().error,null);f.complete('failed');await delay(20);assert.equal(f.client.getSnapshot().failedJobId,null);
  f.setOffline(false);f.client.refresh();await until(()=>f.client.getSnapshot().phase==='failed');assert.equal(f.client.getSnapshot().failedJobId,f.database.job!.id);assert.equal(f.client.getSnapshot().busy,false);assert.equal(f.client.getSnapshot().game.draftRevision,0);
 }finally{f.client.stop();}
});

test('an unconfirmed request stays explicitly unknown after bounded retries and can recover later',async()=>{
 const f=fixture('never-received');f.client.start();
 try{await until(()=>!f.client.getSnapshot().busy);await f.client.send('Build portfolios');await until(()=>f.posts.length===3);await delay(30);
  assert.equal(f.client.getSnapshot().busy,true);assert.equal(f.client.getSnapshot().error,null);assert.equal(f.client.getSnapshot().failedJobId,null);assert.equal(new Set(f.posts.map(p=>p.requestId)).size,1);
  f.accept(f.posts[0]);f.client.refresh();await until(()=>f.client.getSnapshot().phase==='running');f.complete();f.client.refresh();await until(()=>!f.client.getSnapshot().busy);
 }finally{f.client.stop();}
});

test('an explicit rejected request preserves its error and does not invent a failed generation',async()=>{
 const f=fixture('reject');f.client.start();
 try{await until(()=>!f.client.getSnapshot().busy);assert.equal(await f.client.send('Invalid request'),false);await delay(30);assert.equal(f.client.getSnapshot().error,'Message is required.');assert.equal(f.client.getSnapshot().failedJobId,null);assert.equal(f.client.getSnapshot().busy,false);assert.equal(f.database.job,null);
 }finally{f.client.stop();}
});
