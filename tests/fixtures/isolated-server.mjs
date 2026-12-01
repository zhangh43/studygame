// Test-only generated application. Its deliberately minimal API verifies the
// platform's execution/storage isolation; it is not a school-auth template.
import http from 'node:http';
import net from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { readFile,writeFile,unlink,access,readdir } from 'node:fs/promises';
let connection;
function db(){if(!connection){connection=new DatabaseSync(process.env.DATABASE_PATH);connection.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS state(id INTEGER PRIMARY KEY,value TEXT);');}return connection;}
const json=(response,status,value)=>{response.writeHead(status,{'Content-Type':'application/json'});response.end(JSON.stringify(value));};
const server=http.createServer(async(request,response)=>{try{
 const url=new URL(request.url,'http://test');
 if(url.pathname==='/healthz')return json(response,200,{status:'ok'});
 if(url.pathname==='/api/value'){
  if(request.method==='POST'){const chunks=[];for await(const chunk of request)chunks.push(chunk);const {value}=JSON.parse(Buffer.concat(chunks));db().prepare('INSERT INTO state VALUES (1,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value').run(value);}
  return json(response,200,{value:db().prepare('SELECT value FROM state WHERE id=1').get()?.value??null,projectId:process.env.PROJECT_ID});
 }
 if(url.pathname==='/api/owner')return json(response,200,{owner:request.headers['x-project-owner']==='1',authorization:request.headers.authorization??null});
 if(url.pathname==='/api/cookies'){
  if(request.method==='POST')response.setHeader('Set-Cookie',['school_session=school-session-secret; Path=/; HttpOnly','game_studio_session=forged-platform; Path=/','project_access=forged-owner; Path=/']);
  return json(response,200,{cookie:request.headers.cookie??''});
 }
 if(url.pathname==='/api/capabilities'){
  let canWriteSource=false;try{await writeFile('/app/frontend/forbidden.txt','x');canWriteSource=true;await unlink('/app/frontend/forbidden.txt');}catch{}
  return json(response,200,{platformSecrets:['DATABASE_URL','SESSION_SECRET','PROJECT_RUNNER_TOKEN','PROJECT_GATEWAY_TOKEN','PROJECT_PREVIEW_SECRET','OPENAI_API_KEY','AZURE_OPENAI_API_KEY'].some(key=>Boolean(process.env[key])),dockerSocket:await access('/var/run/docker.sock').then(()=>true).catch(()=>false),canWriteSource,dataFiles:await readdir('/data')});
 }
 if(url.pathname==='/api/probe'){
  const reachable=await new Promise(resolve=>{const socket=net.createConnection({host:url.searchParams.get('host'),port:3000});socket.setTimeout(300);socket.on('connect',()=>{socket.destroy();resolve(true);});socket.on('timeout',()=>{socket.destroy();resolve(false);});socket.on('error',()=>resolve(false));});return json(response,200,{reachable});
 }
 if(url.pathname.startsWith('/api/'))return json(response,404,{error:'Not found'});
 response.writeHead(200,{'Content-Type':'text/html'});response.end(await readFile('/app/frontend/index.html'));
}catch(error){json(response,500,{error:error.message});}});
server.listen(Number(process.env.PORT??3000),'0.0.0.0');
