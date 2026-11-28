import type { ToolResult } from '../lib/types';
import type { SandboxAction } from './policy.mjs';
export class ActionJournal {
 constructor(directory:string);
 read(action:SandboxAction):Promise<null|{fingerprint:string;state:string;result?:ToolResult}>;
 markStarted(action:SandboxAction):Promise<void>;
 execute(action:SandboxAction,fn:()=>Promise<ToolResult>):Promise<ToolResult>;
}
