import type { ToolResult } from '../lib/types';
export interface SandboxAction {ownerId:string;agentId:string;taskId:string;actionId:string;name:string;args:Record<string,unknown>}
export const TOOL_NAMES:string[];
export function validateAction(value:unknown):SandboxAction;
export function sandboxIdentity(ownerId:string,agentId:string):{name:string;volume:string;hash:string};
export function safeWorkspacePath(root:string,input?:string,allowMissing?:boolean):Promise<string>;
export function containerConfig(ownerId:string,agentId:string,options?:{image?:string;proxy?:string;network?:string;memoryBytes?:number;nanoCpus?:number}):{
 name:string;Image:string;User:string;WorkingDir:string;Cmd:string[];Env:string[];Labels:Record<string,string>;
 HostConfig:{Privileged:boolean;ReadonlyRootfs:boolean;CapDrop:string[];SecurityOpt:string[];Memory:number;NanoCpus:number;PidsLimit:number;NetworkMode:string;Mounts:{Type:string;Source:string;Target:string}[];Tmpfs:Record<string,string>;ShmSize:number;RestartPolicy:{Name:string};LogConfig:{Type:string;Config:Record<string,string>}};
};
