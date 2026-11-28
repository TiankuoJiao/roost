import type { Server } from 'node:http';
export function createBroker(options?:{docker?:unknown;token?:string;image?:string;network?:string;proxy?:string;stateDir?:string;idleMs?:number}):{server:Server;stopOwner(ownerId:string):Promise<{stopped:number}>;stopIdle(now?:number):Promise<{stopped:number}>};
