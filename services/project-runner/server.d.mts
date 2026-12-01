import type { Server } from 'node:http';
export function createRunner(options?:Record<string,unknown>):Promise<{server:Server}>;
