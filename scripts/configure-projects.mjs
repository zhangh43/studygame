import { readFile,writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
const args=process.argv.slice(2),httpMode=args.includes('--http');
const domain=args[args.indexOf('--domain')+1],host=args[args.indexOf('--host')+1];
if(httpMode?(!args.includes('--host')||!host||!/^[a-z0-9.-]+$/i.test(host)):(!args.includes('--domain')||!domain||!/^[a-z0-9.-]+$/i.test(domain)))throw new Error('Usage: --http --host PUBLIC_IP, or --domain projects.YOUR_PLATFORM_DOMAIN');
const filename='.env';let content=await readFile(filename,'utf8');
function value(key){return content.match(new RegExp('^'+key+'=(.*)$','m'))?.[1]?.trim().replace(/^['"]|['"]$/g,'');}
const platform=new URL(value('APP_URL')??'http://localhost:3000');
if(httpMode?(platform.protocol!=='http:'||platform.hostname!==host):(platform.protocol!=='https:'||!domain.endsWith('.'+platform.hostname)))throw new Error('APP_URL must match the selected HTTP public host or HTTPS parent domain.');
function set(key,text){const pattern=new RegExp('^'+key+'=.*$','m');if(pattern.test(content))content=content.replace(pattern,key+'='+text);else content+='\n'+key+'='+text;}
for(const key of ['PROJECT_RUNNER_TOKEN','PROJECT_GATEWAY_TOKEN','PROJECT_PREVIEW_SECRET'])if(!value(key))set(key,randomBytes(32).toString('hex'));
const keys=['PROJECT_RUNNER_TOKEN','PROJECT_GATEWAY_TOKEN','PROJECT_PREVIEW_SECRET'];
if(keys.some(key=>value(key).length<24)||new Set(keys.map(value)).size!==3)throw new Error('The three project secrets must be distinct and at least 24 characters.');
if(httpMode){
 const compose=value('COMPOSE_FILE');
 if(compose && !['docker-compose.yml','docker-compose.yml:docker-compose.http.yml'].includes(compose))throw new Error('Retain your custom COMPOSE_FILE and add docker-compose.http.yml explicitly.');
 set('COMPOSE_FILE','docker-compose.yml:docker-compose.http.yml');
 set('PROJECT_ROUTING_MODE','ports');set('PROJECT_PUBLIC_HOST',host.toLowerCase());set('PROJECT_APP_SCHEME','http');if(!value('PROJECT_PORT_START'))set('PROJECT_PORT_START','20000');if(!value('PROJECT_PORT_END'))set('PROJECT_PORT_END','20199');
}
else{if(value('COMPOSE_FILE')==='docker-compose.yml:docker-compose.http.yml')set('COMPOSE_FILE','docker-compose.yml');set('PROJECT_ROUTING_MODE','domain');set('PROJECT_APP_DOMAIN',domain.toLowerCase());set('PROJECT_APP_SCHEME','https');}
await writeFile(filename,content.endsWith('\n')?content:content+'\n',{mode:0o600});
console.log('Project hosting settings written; platform/database/provider credentials preserved. '+(httpMode?'Use docker-compose.http.yml and allow the configured TCP project port range.':'Add wildcard DNS for *.'+domain));
