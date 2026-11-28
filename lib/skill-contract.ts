import { z } from 'zod';
import { digest } from './permissions';
import type { Entity } from './types';

export const SkillParameterSchema=z.object({name:z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,49}$/),type:z.enum(['string','number','boolean','array','object']),description:z.string().min(1).max(1000),required:z.boolean()});
export const SkillCaseSchema=z.object({name:z.string().min(1).max(160),inputJson:z.string().min(2).max(64000),expectedJson:z.string().min(1).max(64000)});
export const SkillProposalSchema=z.object({reusable:z.boolean(),reason:z.string().min(1).max(2000),name:z.string().max(160),description:z.string().max(4000),inputDescription:z.string().max(4000),outputDescription:z.string().max(4000),parameters:z.array(SkillParameterSchema).max(16),script:z.string().max(24000),tests:z.array(SkillCaseSchema).max(5)});
export const SkillReviewSchema=z.object({accepted:z.boolean(),reason:z.string().min(1).max(2000),tests:z.array(SkillCaseSchema).max(5)});
export type SkillParameter=z.infer<typeof SkillParameterSchema>;
export type SkillCase=z.infer<typeof SkillCaseSchema>;
export type SkillProposal=z.infer<typeof SkillProposalSchema>;
export type SkillReview=z.infer<typeof SkillReviewSchema>;
export interface SkillSource {taskId:string;agentId:string;prompt:string;result:string;actions:{id:string;tool:string;args:Record<string,unknown>;output:unknown}[]}
export interface SkillValidation {name:string;kind:'example'|'heldout'|'repeat';passed:boolean;inputHash:string;expectedHash:string;actualHash?:string;error?:string;checkedAt:string}
export interface SkillLearning extends Entity {
  taskId:string;agentId:string;state:'queued'|'summarizing'|'validating'|'published'|'skipped'|'rejected'|'failed';
  reason?:string;source?:SkillSource;proposal?:SkillProposal;review?:SkillReview;checks:SkillValidation[];skillId?:string;versionHash?:string;
}
export interface LearnedSkillProof {jobId:string;sourceTaskIds:string[];versionHash:string;validatedAt:string;testCount:number}
export interface SkillContract {script:string;parameters:SkillParameter[];inputDescription:string;outputDescription:string}
export function skillVersionHash(value:SkillContract):string{return digest({runtime:'isolated-json-v1',script:value.script,parameters:value.parameters,inputDescription:value.inputDescription,outputDescription:value.outputDescription});}
