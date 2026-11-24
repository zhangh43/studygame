import { ProjectStore, ProjectError, entityTypes } from './legacy-store.mjs';
const name='school_session';
async function body(request,limit=1024*1024){const chunks=[];let size=0;for await(const chunk of request){size+=chunk.length;if(size>limit)throw new ProjectError('Request too large',413);chunks.push(chunk);}return Buffer.concat(chunks);}
function cookie(request){return String(request.headers.cookie??'').split(';').map(value=>value.trim()).find(value=>value.startsWith(name+'='))?.slice(name.length+1);}
function json(response,status,value){response.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});response.end(JSON.stringify(value));}
export async function legacyApi(request,response,url){
  if(!url.pathname.startsWith('/api/legacy'))return false;
  const store=new ProjectStore(process.env.DATABASE_PATH);
  try{
    const token=cookie(request),user=store.authenticate(token);
    if(request.method!=='GET'){
      const origin=request.headers.origin;
      if(origin&&new URL(origin).host!==request.headers.host)throw new ProjectError('Untrusted origin',403);
    }
    if(request.method==='POST'&&url.pathname==='/api/legacy/photos'){
      if(!user)throw new ProjectError('School sign-in required',401);
      const bytes=await body(request,97*1024*1024);const form=await new Response(bytes,{headers:{'Content-Type':request.headers['content-type']}}).formData();
      const files=await Promise.all(form.getAll('photos').map(async file=>({mime:file.type,bytes:Buffer.from(await file.arrayBuffer())})));
      json(response,201,store.uploadPhotos(user,JSON.parse(String(form.get('metadata'))),files));return true;
    }
    const photo=url.pathname.match(/^\/api\/legacy\/photos\/([a-f0-9-]+)$/);
    if(request.method==='GET'&&photo){if(!user)throw new ProjectError('School sign-in required',401);const value=store.photo(user,photo[1]);response.writeHead(200,{'Content-Type':value.mime,'Cache-Control':'no-store'});response.end(value.bytes);return true;}
    if(request.method!=='POST'||url.pathname!=='/api/legacy')throw new ProjectError('Not found',404);
    const {operation,input}=JSON.parse((await body(request)).toString());
    const creator=request.headers['x-project-owner']==='1';
    if(operation==='me'){json(response,200,{user,initialized:store.initialized(),canSetup:creator&&!store.initialized()});return true;}
    if(operation==='setup'){json(response,200,await store.setup(input,creator));return true;}
    if(operation==='login'){const result=await store.login(input.username,input.password);response.setHeader('Set-Cookie',`${name}=${result.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800${request.headers['x-forwarded-proto']==='https'?'; Secure':''}`);json(response,200,{user:result.user});return true;}
    if(operation==='logout'){store.logout(token);response.setHeader('Set-Cookie',`${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);json(response,200,{ok:true});return true;}
    if(!user)throw new ProjectError('School sign-in required',401);
    let result;
    switch(operation){case'users':result=store.users(user);break;case'createUser':result=await store.createUser(user,input);break;case'list':if(!entityTypes.includes(input))throw new ProjectError('Unknown entity');result=store.list(user,input);break;case'save':result=store.save(user,input);break;case'submitLesson':result=store.submitLesson(user,input);break;case'completeFollowUp':result=store.completeFollowUp(user,input);break;case'photos':result=store.photoMetadata(user);break;case'moderatePhoto':result=store.moderatePhoto(user,input);break;default:throw new ProjectError('Unknown operation');}
    json(response,200,result);return true;
  }catch(error){json(response,error instanceof ProjectError?error.status:400,{error:error instanceof ProjectError?error.message:'Invalid school request'});return true;}finally{store.close();}
}
