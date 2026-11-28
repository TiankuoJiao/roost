import type { ToolResult } from '../lib/types';
export function createAgentWorker(options?:{workspace?:string;proxy?:string;browserExecutable?:string;testOrigins?:string[]}):{
 execute(name:string,args:Record<string,unknown>):Promise<ToolResult>;
 close():Promise<void>;
};
