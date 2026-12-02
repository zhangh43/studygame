// Generation and deployment use independent queues: finished source must never
// wait behind another long model call before it can be checked and committed.
export class WorkQueue {
  constructor(limit, name) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 16) throw new Error(`${name} concurrency must be 1–16`);
    this.limit=limit;this.name=name;this.running=new Set();this.waiters=[];
  }
  snapshot() {
    return {limit:this.limit,active:this.running.size,pending:this.waiters.length,
      running:[...this.running].map(entry=>entry.metadata),
      waiting:this.waiters.map((entry,index)=>({...entry.metadata,position:index+1}))};
  }
  tryAcquire(metadata={}) {
    if(this.running.size>=this.limit)return null;
    return this.grant({metadata:{...metadata,queuedAt:new Date().toISOString()}});
  }
  async acquire(signal, metadata={}) {
    signal?.throwIfAborted();
    const entry={metadata:{...metadata,queuedAt:new Date().toISOString()}};
    if(this.running.size<this.limit)return this.grant(entry);
    if(this.waiters.length>=128)throw Object.assign(new Error(`${this.name} queue is full; retry later`),{status:429});
    return new Promise((resolve,reject)=>{
      const cancel=()=>{const index=this.waiters.indexOf(entry);if(index>=0)this.waiters.splice(index,1);reject(signal.reason);};
      entry.resolve=resolve;entry.cleanup=()=>signal?.removeEventListener('abort',cancel);
      this.waiters.push(entry);signal?.addEventListener('abort',cancel,{once:true});
    });
  }
  grant(entry) {
    this.running.add(entry);entry.metadata.startedAt=new Date().toISOString();let released=false;
    return ()=>{
      if(released)return;released=true;this.running.delete(entry);
      const next=this.waiters.shift();if(next){next.cleanup();next.resolve(this.grant(next));}
    };
  }
}
