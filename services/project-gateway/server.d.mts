import type { Server } from 'node:http';
export function parseProjectHost(host:unknown,domain:string):null|{id:string;env:'preview'|'published';hostname:string};
export function createGateway(options?:Record<string,string>):Server;
export function startGateway(options?:Record<string,string|number>):Promise<{close:()=>Promise<unknown>}>;
