// Real Docker/PostgreSQL integration harness. All resources have a unique label;
// it never uses the application's .env, production databases or existing volumes.
import { execFileSync,spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp,rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { setTimeout as pause } from 'node:timers/promises';
import { Pool } from 'pg';
const run='iso-'+randomBytes(4).toString('hex'),directory=await mkdtemp(path.join(os.tmpdir(),run+'-'));
const processes=[],containers=[],volumes=[];
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8',maxBuffer:32*1024*1024}).trim();
const inspect=id=>JSON.parse(docker('inspect',id))[0];
const port=(id,internal)=>Number(inspect(id).NetworkSettings.Ports[internal+'/tcp'][0].HostPort);
const availablePort=()=>new Promise((resolve,reject)=>{const server=net.createServer();server.listen(0,'127.0.0.1',()=>{const value=server.address().port;server.close(()=>resolve(value));});server.on('error',reject);});
async function availableRange(){
 for(let attempt=0;attempt<50;attempt++){
  const start=22000+Math.floor(Math.random()*20000),servers=[];
  try{for(let port=start;port<start+20;port++){const server=net.createServer();servers.push(server);await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});}return{start,end:start+19};}
  catch{}finally{for(const server of servers)server.close();}
 }
 throw new Error('No free project port test range');
}
async function ready(url,timeout=60000){const end=Date.now()+timeout;while(Date.now()<end){try{if((await fetch(url,{signal:AbortSignal.timeout(1500)})).ok)return;}catch{}await pause(200);}throw new Error('Service did not become ready: '+url);}
function start(args,env){const child=spawn(process.execPath,args,{env:{...process.env,...env},stdio:['ignore','pipe','pipe']});let output='';child.stdout.on('data',chunk=>{output=(output+chunk).slice(-15000);});child.stderr.on('data',chunk=>{output=(output+chunk).slice(-15000);});processes.push({child,output:()=>output});return child;}
function command(args,env={}){execFileSync(process.execPath,args,{env:{...process.env,...env},stdio:'inherit'});}
let gatewayUrl,runnerUrl,databaseUrl;
try{
 const mode=process.env.PROJECT_TEST_ROUTING_MODE??'domain',range=await availableRange();
 if(process.env.ISOLATION_SKIP_BUILD!=='1'){
  const nodeImage=process.env.PROJECT_TEST_NODE_IMAGE??'node:24-bookworm-slim';
  docker('build','--build-arg','NODE_IMAGE='+nodeImage,'-f','services/project-runner/Dockerfile','-t','course-project-runner:1','.');
  docker('build','-f','tests/fixtures/agent.Dockerfile','-t','course-project-test-agent:1','.');
  command(['node_modules/next/dist/bin/next','build']);
 }
 const control=randomBytes(32).toString('hex'),proxy=randomBytes(32).toString('hex'),preview=randomBytes(32).toString('hex');
 const registry=run+'-state';docker('volume','create','--label','course.managed='+run,registry);volumes.push(registry);
 const runnerPort=await availablePort();
 const runner=docker('run','-d','--name',run+'-runner','--label','course.testRun='+run,'-p',`127.0.0.1:${runnerPort}:8080`,'-v','/var/run/docker.sock:/var/run/docker.sock','-v',registry+':/state','-e','PROJECT_RESOURCE_PREFIX='+run,'-e','PROJECT_RUNTIME_IMAGE=course-project-runner:1','-e','PROJECT_AGENT_IMAGE=course-project-test-agent:1','-e','PROJECT_RUNNER_TOKEN='+control,'-e','PROJECT_GATEWAY_TOKEN='+proxy,'-e','PROJECT_PORT_START='+range.start,'-e','PROJECT_PORT_END='+range.end,'-e','PROJECT_NETWORK_POOL=10.240.0.0/16','-e','OPENAI_API_KEY=fake-provider-key-for-isolation-tests','course-project-runner:1');containers.push(runner);
 runnerUrl='http://127.0.0.1:'+port(runner,8080);await ready(runnerUrl+'/healthz');
 const postgres=docker('run','-d','--name',run+'-postgres','--label','course.testRun='+run,'-p','127.0.0.1::5432','-e','POSTGRES_USER=game_studio','-e','POSTGRES_DB=game_studio','-e','POSTGRES_PASSWORD=isolated-test-password','postgres:17-alpine');containers.push(postgres);
 databaseUrl=`postgres://game_studio:isolated-test-password@127.0.0.1:${port(postgres,5432)}/game_studio`;
 // pg_isready inside the container also sees PostgreSQL's temporary bootstrap
 // server. Wait for SQL through the actual published TCP port instead.
 const readyDatabase=new Pool({connectionString:databaseUrl,max:1,connectionTimeoutMillis:1000});readyDatabase.on('error',()=>{});
 let databaseReady=false;
 try{for(let attempt=0;attempt<150;attempt++){try{await readyDatabase.query('SELECT 1');databaseReady=true;break;}catch{await pause(200);}}}finally{await readyDatabase.end();}
 if(!databaseReady)throw new Error('Disposable PostgreSQL did not become ready');
 const appPort=await availablePort(),gatewayPort=await availablePort(),appUrl='http://localhost:'+appPort;
 gatewayUrl='http://127.0.0.1:'+gatewayPort;
 const appDomain='projects.localhost:'+gatewayPort;
 const env={DATABASE_URL:databaseUrl,APP_URL:appUrl,SESSION_SECRET:'isolated-integration-platform-secret',OPENAI_API_KEY:'',AZURE_OPENAI_API_KEY:'',WORKSPACE_ROOT:path.join(directory,'workspaces'),PUBLISHED_ROOT:path.join(directory,'published'),PROJECT_DATA_ROOT:path.join(directory,'legacy-data'),PROJECT_RUNNER_URL:runnerUrl,PROJECT_RUNNER_TOKEN:control,PROJECT_PREVIEW_SECRET:preview,PROJECT_APP_DOMAIN:appDomain,PROJECT_APP_SCHEME:'http',PROJECT_ROUTING_MODE:mode,PROJECT_PUBLIC_HOST:'127.0.0.1',PROJECT_PORT_START:String(range.start),PROJECT_PORT_END:String(range.end)};
 command(['scripts/migrate.mjs'],env);
 start(['services/project-gateway/server.mjs'],{...env,PORT:String(gatewayPort),PROJECT_GATEWAY_TOKEN:proxy});await ready(gatewayUrl+'/healthz');
 start(['node_modules/next/dist/bin/next','start','-p',String(appPort)],env);await ready(appUrl+'/api/health');
 console.log('Running PostgreSQL and real container-isolation tests against disposable resources.');
 command(['--test','--test-concurrency=1','--import','tsx','tests/admin.test.ts','tests/projects.test.ts','tests/runner.test.ts'],{...env,ADMIN_TEST_URL:appUrl,ADMIN_TEST_DATABASE_URL:databaseUrl,PROJECT_TEST_URL:appUrl,PROJECT_TEST_DATABASE_URL:databaseUrl,PROJECT_TEST_GATEWAY_URL:gatewayUrl,ISOLATION_RUNNER_URL:runnerUrl,ISOLATION_CONTROL_TOKEN:control,ISOLATION_GATEWAY_TOKEN:proxy,ISOLATION_PREVIEW_SECRET:preview,ISOLATION_PREFIX:run,ISOLATION_RUNNER_ID:runner,PROJECT_TEST_WORKSPACE_ROOT:env.WORKSPACE_ROOT,PROJECT_TEST_LEGACY_ROOT:env.PROJECT_DATA_ROOT});
 console.log('All isolated-runtime integration checks passed.');
}catch(error){
 console.error('Isolation verification failed:',String(error.message).slice(0,300));
 for(const item of processes)console.error(item.output());
 for(const id of containers.slice(0,1)){try{console.error(docker('logs','--tail','80',id));}catch{}}
 process.exitCode=1;
}finally{
 for(const {child}of processes)child.kill('SIGTERM');await pause(300);
 // Stop the controller before deleting child resources, so it cannot restart them.
 for(const id of containers){try{docker('rm','-f',id);}catch{}}
 for(const id of docker('ps','-aq','--filter','label=course.managed='+run).split('\n').filter(Boolean)){try{docker('rm','-f',id);}catch{}}
 for(const name of docker('network','ls','-q','--filter','label=course.managed='+run).split('\n').filter(Boolean)){try{docker('network','rm',name);}catch{}}
 for(const name of new Set([...docker('volume','ls','-q','--filter','label=course.managed='+run).split('\n').filter(Boolean),...volumes])){try{docker('volume','rm',name);}catch{}}
 await rm(directory,{recursive:true,force:true});
}
