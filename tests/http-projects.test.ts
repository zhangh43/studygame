import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { PortRegistry, portRange } from '../services/project-runner/ports.mjs';
import { availableSubnet } from '../services/project-runner/network-pool.mjs';
import { requestCookies,responseCookies } from '../services/project-gateway/cookies.mjs';

test('port reservations are unique under concurrency, durable, environment-scoped and never recycled',async()=>{
 const directory=await mkdtemp(path.join(os.tmpdir(),'project-ports-'));
 try{
  const a=randomUUID(),b=randomUUID(),ports=new PortRegistry(directory,'test',{start:23000,end:23002});await ports.load();
  const allocated=await Promise.all([ports.allocate(a,'preview'),ports.allocate(a,'preview'),ports.allocate(a,'published'),ports.allocate(b,'preview')]);
  assert.equal(allocated[0].port,allocated[1].port);assert.equal(new Set(allocated.map(value=>value.port)).size,3);
  const restored=new PortRegistry(directory,'test',{start:23000,end:23002});await restored.load();
  assert.equal((await restored.allocate(a,'preview')).port,allocated[0].port);
  assert.equal(restored.lookup(allocated[2].port)?.env,'published');
  await assert.rejects(restored.allocate(b,'published'),/range is full/);
  const expanded=new PortRegistry(directory,'test',{start:23000,end:23003});await expanded.load();
  assert.equal((await expanded.allocate(b,'published')).port,23003);
  assert.throws(()=>portRange(80,100));assert.throws(()=>portRange(24000,23000));
 }finally{await rm(directory,{recursive:true,force:true});}
});

test('HTTP gateway cookie envelopes reject platform cookies, forgery, sibling projects and sibling environments',()=>{
 const secret='a-private-test-signing-secret-long-enough',a={id:randomUUID(),env:'published'},b={id:randomUUID(),env:'published'};
 const cookies=responseCookies(['school_session=secret; Domain=74.226.112.123; Path=/api; HttpOnly; Max-Age=100','game_studio_session=attack; Path=/','__Host-platform_session=attack; Path=/','project_access=attack; Path=/'],secret,a,'/api/login',false);
 assert.equal(cookies.length,1);assert.match(cookies[0],/HttpOnly; SameSite=Lax/);assert.equal(cookies[0].includes('Domain='),false);assert.equal(cookies[0].includes('=secret;'),false);
 const browser=cookies[0].split(';')[0]+'; game_studio_session=platform; school_session=forged';
 assert.equal(requestCookies(browser,secret,a,'/api/me'),'school_session=secret');
 assert.equal(requestCookies(browser,secret,a,'/apiary'),'');
 assert.equal(requestCookies(browser,secret,a,'/'),'');
 assert.equal(requestCookies(browser,secret,b,'/api/me'),'');
 assert.equal(requestCookies(browser,secret,{...a,env:'preview'},'/api/me'),'');
 assert.equal(requestCookies(browser,secret+'wrong',a,'/api/me'),'');
 const logout=responseCookies(['school_session=; Path=/api; Max-Age=0'],secret,a,'/api/logout',false)[0];
 assert.equal(logout.split('=')[0],cookies[0].split('=')[0]);assert.match(logout,/Max-Age=0/);
});

test('dedicated project subnets avoid existing Docker networks without restarting the daemon',()=>{
 assert.equal(availableSubnet('10.240.0.0/16',[]),'10.240.0.0/28');
 assert.equal(availableSubnet('10.240.0.0/16',[{IPAM:{Config:[{Subnet:'10.240.0.0/24'}]}}]),'10.240.1.0/28');
 assert.throws(()=>availableSubnet('10.240.0.0/24',[{IPAM:{Config:[{Subnet:'10.240.0.0/16'}]}}]),/pool is full/);
 assert.throws(()=>availableSubnet('10.999.0.0/16',[]));
});
