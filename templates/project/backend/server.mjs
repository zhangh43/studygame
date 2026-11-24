import http from 'node:http';
import { database,hasMigrations } from './database.mjs';
if(hasMigrations())database();
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const frontend = fileURLToPath(new URL('../frontend/', import.meta.url));
const mime = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.svg':'image/svg+xml', '.json':'application/json' };
export function json(response,status,body) { response.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});response.end(JSON.stringify(body)); }
const server = http.createServer(async (request,response) => {
  try {
    const url = new URL(request.url,'http://project');
    if (url.pathname === '/healthz') return json(response,200,{status:'ok'});
    // Build this project's OWN authenticated API here. Keep school users, roles,
    // course data and uploads in this project's DATABASE_PATH / DATA_DIR.
    if (url.pathname.startsWith('/api/')) return json(response,404,{error:'This feature has not been built yet.'});
    if (!['GET','HEAD'].includes(request.method)) return json(response,405,{error:'Method not allowed'});
    const file = path.resolve(frontend,'.'+decodeURIComponent(url.pathname === '/'?'/index.html':url.pathname));
    if (!file.startsWith(frontend)) return json(response,403,{error:'Forbidden'});
    const bytes = await readFile(file);
    response.writeHead(200,{'Content-Type':mime[path.extname(file)]??'application/octet-stream','X-Content-Type-Options':'nosniff'});response.end(request.method==='HEAD'?undefined:bytes);
  } catch(error) { json(response,error.code==='ENOENT'?404:500,{error:error.code==='ENOENT'?'Not found':'Request failed'}); }
});
server.listen(Number(process.env.PORT??3000),process.env.HOST??'0.0.0.0');
