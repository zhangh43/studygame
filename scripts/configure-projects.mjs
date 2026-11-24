import { readFile,writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
const args=process.argv.slice(2);const domain=args[args.indexOf('--domain')+1];
if(!args.includes('--domain')||!domain||!/^[a-z0-9.-]+$/i.test(domain))throw new Error('Usage: node scripts/configure-projects.mjs --domain projects.YOUR_PLATFORM_DOMAIN');
const filename='.env';let content=await readFile(filename,'utf8');
function value(key){return content.match(new RegExp('^'+key+'=(.*)$','m'))?.[1]?.trim().replace(/^['"]|['"]$/g,'');}
const platform=new URL(value('APP_URL')??'http://localhost:3000');
if(platform.protocol!=='https:'||!domain.endsWith('.'+platform.hostname))throw new Error('Set APP_URL to your public HTTPS platform URL and use a project domain below that hostname (for example projects.studio.example.com).');
function set(key,text){const pattern=new RegExp('^'+key+'=.*$','m');if(pattern.test(content))content=content.replace(pattern,key+'='+text);else content+='\n'+key+'='+text;}
for(const key of ['PROJECT_RUNNER_TOKEN','PROJECT_GATEWAY_TOKEN','PROJECT_PREVIEW_SECRET'])if(!value(key))set(key,randomBytes(32).toString('hex'));
set('PROJECT_APP_DOMAIN',domain.toLowerCase());set('PROJECT_APP_SCHEME','https');
await writeFile(filename,content.endsWith('\n')?content:content+'\n',{mode:0o600});
console.log('Project hosting settings written. Existing PostgreSQL and platform secrets were preserved. Add wildcard DNS for *.'+domain+' before starting the stack.');
