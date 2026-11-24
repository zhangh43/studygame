import type { Server } from 'node:http';
export function parseProjectHost(host:unknown,domain:string):null|{id:string;env:'preview'|'published';hostname:string};
export function createGateway(options?:Record<string,string>):Server;
