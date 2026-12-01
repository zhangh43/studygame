import type { GenerationSnapshot,StudioGame,StudioMessage } from './generation-types';

type Phase='checking'|'idle'|'running'|'reconnecting'|'unconfirmed'|'succeeded'|'failed'|'auth';
export type GenerationView={
 game:StudioGame;messages:StudioMessage[];busy:boolean;phase:Phase;progress:string|null;
 error:string|null;failedJobId:string|null;background:boolean;previewVersion:number;
};
type Pending={id:string;message:string|null;accepted:boolean;messageCount:number;attempts:number;lastAttempt:number};
type Options={fetch?:typeof fetch;pollMs?:number;idleMs?:number;retryMs?:number;requestTimeoutMs?:number;makeId?:()=>string};

// randomUUID is unavailable on a public HTTP origin; getRandomValues works there.
export function generationRequestId() {
 const bytes=crypto.getRandomValues(new Uint8Array(16));bytes[6]=(bytes[6]&15)|64;bytes[8]=(bytes[8]&63)|128;
 const hex=Array.from(bytes,value=>value.toString(16).padStart(2,'0')).join('');
 return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}

// SSE is a progress channel. Only durable job status can confirm success/failure.
// This controller is independent of React so disconnect/recovery races are testable.
export class GenerationClient {
 private state:GenerationView;
 private listeners=new Set<()=>void>();
 private pending:Pending|null=null;
 private terminalId:string|null=null;
 private life:AbortController|null=null;
 private epoch=0;
 private timer:ReturnType<typeof setTimeout>|undefined;
 private pollRun:symbol|null=null;
 private rerun=false;
 private posting=false;
 private postAbort:AbortController|null=null;
 private publicationVersion=0;
 private rejection:string|null=null;
 private transport:typeof fetch;
 private options:Options;
 constructor(game:StudioGame,messages:StudioMessage[],options:Options={}) {
  this.options=options;this.transport=options.fetch??((...args)=>fetch(...args));
  this.state={game,messages,busy:true,phase:'checking',progress:null,error:null,failedJobId:null,background:false,previewVersion:0};
 }
 getSnapshot=()=>this.state;
 subscribe=(listener:()=>void)=>{this.listeners.add(listener);return()=>{this.listeners.delete(listener);};};
 private update(patch:Partial<GenerationView>){this.state={...this.state,...patch};for(const listener of this.listeners)listener();}
 start(){this.stop();this.life=new AbortController();void this.poll();return()=>this.stop();}
 stop(){this.epoch++;this.life?.abort();this.postAbort?.abort();clearTimeout(this.timer);this.pollRun=null;this.posting=false;}
 refresh=()=>{clearTimeout(this.timer);if(this.pollRun)this.rerun=true;else void this.poll();};
 updatePublication(published:boolean){this.publicationVersion++;this.update({game:{...this.state.game,status:published?'published':'draft',publishedRevision:published?this.state.game.draftRevision:this.state.game.publishedRevision}});this.refresh();}
 private schedule(delay:number){clearTimeout(this.timer);this.timer=setTimeout(()=>{void this.poll();},delay);}
 private async poll(){
  if(!this.life||this.life.signal.aborted)return;
  const epoch=this.epoch,token=Symbol(),expected=this.pending?.id??null,life=this.life,publication=this.publicationVersion;
  this.pollRun=token;this.rerun=false;
  const abort=new AbortController(),cancel=()=>abort.abort();life.signal.addEventListener('abort',cancel,{once:true});
  const timeout=setTimeout(cancel,this.options.requestTimeoutMs??12000);
  try {
   const response=await this.transport(`/api/games/${this.state.game.id}/generation${expected?`?jobId=${expected}`:''}`,{cache:'no-store',signal:abort.signal});
   if(epoch!==this.epoch||expected!==(this.pending?.id??null)||publication!==this.publicationVersion)return;
   if(response.status===401||response.status===403||response.status===404){this.update({phase:'auth',busy:true,background:true});return;}
   if(!response.ok)throw new Error('Status unavailable');
   const snapshot=await response.json() as GenerationSnapshot;
   if(epoch!==this.epoch||expected!==(this.pending?.id??null)||publication!==this.publicationVersion)return;
   const job=snapshot.job;
   if(job?.status==='running'){
    if(!this.pending)this.pending={id:job.id,message:null,accepted:true,messageCount:snapshot.messages.length,attempts:0,lastAttempt:Date.now()};
    this.pending.accepted=true;
    const messages=snapshot.messages.length<this.pending.messageCount+1 && this.pending.message
      ?[...snapshot.messages,{id:`local-${job.id}`,role:'user',content:this.pending.message,createdAt:new Date().toISOString()}]:snapshot.messages;
    this.update({game:snapshot.game,messages,busy:true,phase:'running',progress:job.progress??'Codex is working',error:null,failedJobId:null});
   }else if(job){
    const waiting=Boolean(this.pending),changed=this.state.game.draftRevision!==snapshot.game.draftRevision;
    const fresh=this.terminalId!==job.id;this.terminalId=job.id;this.pending=null;
    this.update({game:snapshot.game,messages:snapshot.messages,busy:false,
      phase:job.status==='failed'&&(waiting||fresh)?'failed':waiting||changed?'succeeded':this.state.phase==='failed'?'failed':'idle',
      progress:null,background:false,
      error:this.rejection??(job.status==='failed'?(job.error??'Generation failed.'):null),
      failedJobId:!this.rejection&&job.status==='failed'?job.id:null,
      previewVersion:this.state.previewVersion+(waiting||changed?1:0)});
   }else if(this.pending){
    this.update({busy:true,phase:'unconfirmed',background:true,error:null});
    if(!this.pending.accepted&&!this.posting&&this.pending.message&&this.pending.attempts<3&&Date.now()-this.pending.lastAttempt>=(this.options.retryMs??3000)*Math.max(1,this.pending.attempts))void this.post(this.pending);
   }else{
    this.update({game:snapshot.game,messages:snapshot.messages,busy:false,phase:this.state.phase==='failed'?'failed':'idle',background:false});
   }
  }catch{
   if(epoch===this.epoch&&!life.signal.aborted)this.update({busy:true,phase:'reconnecting',background:true});
  }finally{
   clearTimeout(timeout);life.signal.removeEventListener('abort',cancel);
   if(this.pollRun===token){this.pollRun=null;if(epoch===this.epoch&&!life.signal.aborted)this.schedule(this.rerun?0:this.pending||this.state.busy?(this.options.pollMs??3000):(this.options.idleMs??10000));}
  }
 }
 async send(message:string){
  if(this.state.busy||!this.life||this.life.signal.aborted)return false;
  this.postAbort?.abort();
  this.rejection=null;
  const id=(this.options.makeId??generationRequestId)();
  this.pending={id,message,accepted:false,messageCount:this.state.messages.length,attempts:0,lastAttempt:0};
  this.update({busy:true,phase:'running',progress:'Starting generation',error:null,failedJobId:null,background:false,
    messages:[...this.state.messages,{id:`local-${id}`,role:'user',content:message,createdAt:new Date().toISOString()}]});
  this.refresh();return this.post(this.pending);
 }
 retry=()=>{
  if(this.pending&&!this.pending.accepted&&!this.posting)this.pending.attempts=0;
  this.refresh();
 };
 private async post(pending:Pending){
  const epoch=this.epoch,life=this.life;if(!life||life.signal.aborted)return true;
  const abort=new AbortController(),cancel=()=>abort.abort();this.postAbort=abort;this.posting=true;
  pending.attempts++;pending.lastAttempt=Date.now();life.signal.addEventListener('abort',cancel,{once:true});
  const timeout=setTimeout(cancel,this.options.requestTimeoutMs??30000);
  const current=()=>epoch===this.epoch&&this.pending?.id===pending.id;
  try{
   const response=await this.transport(`/api/games/${this.state.game.id}/chat`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message:pending.message,requestId:pending.id}),signal:abort.signal});
   clearTimeout(timeout);
   if(!current())return true;
   if(response.status===409){
    const body=await response.json();
    this.pending=body.jobId?{id:body.jobId,message:null,accepted:true,messageCount:0,attempts:0,lastAttempt:Date.now()}:null;
    this.update({background:true,phase:'checking',messages:this.state.messages.filter(item=>item.id!==`local-${pending.id}`)});this.refresh();return false;
   }
   if(response.status>=400&&response.status<500){
    const body=await response.json().catch(()=>({}));this.pending=null;
    this.rejection=body.error??'Request could not be started.';
    this.update({busy:false,phase:'idle',error:this.rejection,messages:this.state.messages.filter(item=>item.id!==`local-${pending.id}`)});this.refresh();return false;
   }
   if(!response.ok)throw new Error('Submission status unknown');
   pending.accepted=true;
   this.update({busy:true,phase:'running',background:false});
   if(response.status===202){this.update({background:true});this.refresh();return true;}
   if(!response.body)throw new Error('Stream unavailable');
   const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='',doneEvent=false;
   try{
    while(current()){
     const {value,done}=await reader.read();buffer+=decoder.decode(value,{stream:!done});
     const chunks=buffer.split(/\r?\n\r?\n/);buffer=chunks.pop()??'';
     for(const chunk of chunks){
      const data=chunk.split(/\r?\n/).find(line=>line.startsWith('data: '))?.slice(6);if(!data||!current())continue;
      const event=JSON.parse(data);
      if(event.type==='activity')this.update({progress:event.message});
      if(event.type==='files')this.update({progress:'Writing application files'});
      if(event.type==='revision'||event.type==='done'||event.type==='error'){doneEvent=true;this.refresh();}
     }
     if(done)break;
    }
   }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
   if(current()){this.update({background:true,...(!doneEvent?{phase:'reconnecting' as const}:{})});this.refresh();}
   return true;
  }catch{
   if(current()&&!life.signal.aborted){this.update({busy:true,phase:'reconnecting',background:true,error:null});this.refresh();}
   return true;
  }finally{
   clearTimeout(timeout);life.signal.removeEventListener('abort',cancel);
   if(this.postAbort===abort){this.posting=false;this.postAbort=null;}
  }
 }
}
