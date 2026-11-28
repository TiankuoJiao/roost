import { createHash, randomUUID } from 'node:crypto';
import { stamp, type Memory, type Store } from './types';
import { vectorLiteral } from './store';

interface MemoryInput { ownerId:string; agentId?:string; roomId?:string; content:string; sourceIds:string[]; importance?:number }
interface SemanticInput extends MemoryInput { embedding?:number[]; embeddingModel?:string }
interface SearchInput { ownerId:string; agentId?:string; query:string; embedding?:number[]; embeddingModel?:string; limit?:number }
interface SkillInput {
  ownerId:string;agentId?:string;roomId?:string;name:string;description:string;script:string;
  language:'python'|'javascript'|'shell';approved?:boolean;sourceIds?:string[];
}
interface VectorStore extends Store {
  setMemoryVector(memoryId:string,ownerId:string,embedding:number[],model:string):Promise<void>;
  searchMemoryVectors(input:{ownerId:string;agentId?:string;embedding:number[];model:string;limit:number}):Promise<Memory[]>;
}
interface ManagedMemory extends Memory { consolidatedMemoryIds?:string[]; lastObservedAt?:string }
function supportsVectors(store:Store):store is VectorStore {
  return typeof (store as VectorStore).setMemoryVector === 'function' && typeof (store as VectorStore).searchMemoryVectors === 'function';
}
function normalized(text:string):string { return text.normalize('NFKC').trim().replace(/\s+/g,' '); }
function key(prefix:string, values:unknown[]):string {
  return `${prefix}-${createHash('sha256').update(JSON.stringify(values)).digest('hex').slice(0,40)}`;
}
function checked(input:MemoryInput):MemoryInput {
  const content = normalized(input.content);
  if (!input.ownerId?.trim() || !content || content.length > 120000) throw new Error('Memory content or owner is invalid');
  if (!Array.isArray(input.sourceIds) || input.sourceIds.some(id=>typeof id!=='string' || !id || id.length>250)) throw new Error('Memory sources are invalid');
  if (input.importance !== undefined && (!Number.isFinite(input.importance) || input.importance<0 || input.importance>1)) throw new Error('Memory importance must be between zero and one');
  return {...input,content,sourceIds:[...new Set(input.sourceIds)].slice(0,1000)};
}
function base(input:MemoryInput,kind:Memory['kind'],id:string):ManagedMemory {
  const entity = stamp(input.ownerId,id);
  return {...entity,agentId:input.agentId,roomId:input.roomId,kind,content:input.content,sourceIds:input.sourceIds,
    importance:input.importance ?? 0.5,accessCount:0,archived:false,day:entity.createdAt.slice(0,10),lastObservedAt:entity.createdAt};
}

export async function recordEpisode(store:Store,input:MemoryInput):Promise<Memory> {
  input = checked(input);
  const id = key('episode',[input.ownerId,input.agentId ?? '',input.roomId ?? '',input.sourceIds.length ? [...input.sourceIds].sort() : randomUUID(),input.content]);
  const result = await store.mutate<Memory>('memory',id,input.ownerId,existing=>existing ?? base(input,'episodic',id));
  return result!;
}
export async function saveSemantic(store:Store,input:SemanticInput):Promise<Memory> {
  const valid = checked(input);
  if (input.embedding) {
    vectorLiteral(input.embedding);
    if (!supportsVectors(store)) throw new Error('This store does not provide pgvector search');
  }
  const id = key('semantic',[valid.ownerId,valid.agentId ?? '',valid.content.toLocaleLowerCase()]);
  const value = await store.mutate<ManagedMemory>('memory',id,valid.ownerId,old => old ? {...old,
    sourceIds:[...new Set([...old.sourceIds,...valid.sourceIds])].slice(0,1000),
    importance:Math.max(old.importance,valid.importance ?? 0.5),updatedAt:new Date().toISOString(),archived:false,
    lastObservedAt:valid.sourceIds.some(source=>!old.sourceIds.includes(source)) ? new Date().toISOString() : old.lastObservedAt ?? old.createdAt,
  } : base(valid,'semantic',id));
  if (input.embedding && supportsVectors(store)) {
    await store.setMemoryVector(id,valid.ownerId,input.embedding,input.embeddingModel?.trim() || 'unspecified');
    return (await store.get<Memory>('memory',id,valid.ownerId))!;
  }
  return value!;
}
export async function saveSkill(store:Store,input:SkillInput):Promise<Memory> {
  if (!input.name?.trim() || input.name.length>180 || !input.description?.trim() || !input.script?.trim() || input.script.length>100000 || !['python','javascript','shell'].includes(input.language)) throw new Error('Skill name, description, script and language are required');
  const memoryInput = checked({...input,content:`${input.name.trim()}\n${input.description.trim()}`,sourceIds:input.sourceIds ?? []});
  const id = key('skill',[input.ownerId,input.agentId ?? '',normalized(input.name).toLocaleLowerCase()]);
  const skill:Memory['skill'] = {name:input.name.trim(),description:input.description.trim(),script:input.script,language:input.language,approved:input.approved ?? false};
  return (await store.mutate<Memory>('memory',id,input.ownerId,existing => ({
    ...(existing ?? base(memoryInput,'procedural',id)),content:memoryInput.content,skill,
    sourceIds:[...new Set([...(existing?.sourceIds ?? []),...memoryInput.sourceIds])],
    updatedAt:new Date().toISOString(),archived:false,
  })))!;
}

function lexicalScore(content:string,query:string):number {
  const text = normalized(content).toLocaleLowerCase();
  const needle = normalized(query).toLocaleLowerCase();
  if (!needle) return 1;
  if (text.includes(needle)) return 2;
  const tokens = needle.match(/[\p{L}\p{N}]+/gu) ?? [];
  const expanded = tokens.flatMap(token => /[\u3400-\u9fff]/.test(token) && token.length>2 ? [token,...Array.from({length:token.length-1},(_,i)=>token.slice(i,i+2))] : [token]);
  const hits = expanded.filter(token=>text.includes(token)).length;
  return hits ? hits / expanded.length : 0;
}
export async function searchMemories(store:Store,input:SearchInput):Promise<Memory[]> {
  const limit = Math.max(1,Math.min(100,Math.floor(input.limit ?? 8)));
  let memories:Memory[];
  if (input.embedding) {
    vectorLiteral(input.embedding);
    if (!supportsVectors(store)) throw new Error('This store does not provide pgvector search');
    memories = await store.searchMemoryVectors({...input,embedding:input.embedding,model:input.embeddingModel?.trim() || 'unspecified',limit});
  } else {
    memories = (await store.list<Memory>('memory',input.ownerId))
      .filter(row => !row.archived && (!row.agentId || row.agentId===input.agentId))
      .map(row=>({row,score:lexicalScore(row.content,input.query)})).filter(item=>item.score>0)
      .sort((a,b)=>b.score-a.score || b.row.importance-a.row.importance || b.row.createdAt.localeCompare(a.row.createdAt))
      .slice(0,limit).map(item=>item.row);
  }
  const accessedAt = new Date().toISOString();
  const accessed = await Promise.all(memories.map(memory => store.mutate<Memory>('memory',memory.id,input.ownerId,current => current && !current.archived && (!current.agentId || current.agentId===input.agentId)
    ? {...current,accessCount:current.accessCount+1,lastAccessedAt:accessedAt,updatedAt:accessedAt} : null)));
  return accessed.filter((value):value is Memory=>value !== null);
}

export interface ConsolidationOptions {
  /** Optional model extraction. Results must refer only to supplied episode IDs. */
  extractSemantic?: (episodes:Memory[])=>Promise<Omit<SemanticInput,'ownerId'|'agentId'|'roomId'>[]>;
}
export async function consolidateMemories(store:Store,ownerId:string,now:Date = new Date(),options:ConsolidationOptions = {}):Promise<{merged:number;archived:number}> {
  if (!Number.isFinite(now.getTime())) throw new Error('Invalid consolidation date');
  const memories = (await store.list<ManagedMemory>('memory',ownerId)).filter(memory=>!memory.archived)
    .sort((a,b)=>Number(!!b.embeddingModel)-Number(!!a.embeddingModel) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  let merged=0; let archived=0;
  const canonical = new Map<string,ManagedMemory>();
  for (const memory of memories) {
    const duplicateKey = JSON.stringify([memory.kind,memory.agentId ?? '',memory.kind==='episodic' ? memory.roomId ?? '' : '',normalized(memory.content).toLocaleLowerCase(),memory.kind==='episodic' ? memory.day : '']);
    const first = canonical.get(duplicateKey);
    if (first && memory.kind!=='procedural') {
      await store.mutate<ManagedMemory>('memory',first.id,ownerId,live => !live || live.consolidatedMemoryIds?.includes(memory.id) ? null : {...live,
        sourceIds:[...new Set([...live.sourceIds,...memory.sourceIds])].slice(0,1000),
        accessCount:live.accessCount+memory.accessCount,importance:Math.max(live.importance,memory.importance),updatedAt:now.toISOString(),
        consolidatedMemoryIds:[...(live.consolidatedMemoryIds ?? []),memory.id],
        lastObservedAt:[live.lastObservedAt ?? live.createdAt,memory.lastObservedAt ?? memory.createdAt].sort().at(-1),
        lastAccessedAt:[live.lastAccessedAt,memory.lastAccessedAt].filter((value):value is string=>!!value).sort().at(-1),
      });
      const changed = await store.mutate<Memory>('memory',memory.id,ownerId,live => live && !live.archived ? {...live,archived:true,updatedAt:now.toISOString()} : null);
      if(changed) merged++;
      continue;
    }
    canonical.set(duplicateKey,memory);
  }
  // Read the merged state so new evidence/access from another run cannot be aged
  // using an obsolete snapshot. Archived duplicates remain available as provenance.
  for(const memory of (await store.list<ManagedMemory>('memory',ownerId)).filter(row=>!row.archived)) {
    const freshest=[memory.createdAt,memory.lastAccessedAt,memory.lastObservedAt].filter((value):value is string=>!!value).sort().at(-1)!;
    const ageDays = Math.max(0,(now.getTime()-Date.parse(freshest))/86400000);
    const frequency = Math.min(1,Math.log1p(memory.accessCount)/Math.log(21));
    const retainedScore = (0.7*memory.importance+0.3*frequency)*Math.pow(0.5,ageDays/30);
    const minimumAge = memory.kind==='episodic' ? 30 : 90;
    if (!(memory.kind==='procedural' && memory.skill?.approved) && ageDays>=minimumAge && retainedScore<0.12) {
      const changed = await store.mutate<ManagedMemory>('memory',memory.id,ownerId,live => {
        if(!live || live.archived || live.accessCount!==memory.accessCount || live.lastAccessedAt!==memory.lastAccessedAt || live.lastObservedAt!==memory.lastObservedAt) return null;
        return {...live,archived:true,updatedAt:now.toISOString()};
      });
      if(changed) archived++;
    }
  }
  if (options.extractSemantic) {
    // Separate each agent's context. A public memory never gains private agent facts.
    const byAgent = new Map<string,Memory[]>();
    for(const memory of memories.filter(item=>item.kind==='episodic')) {
      const bucket=memory.agentId ?? '';byAgent.set(bucket,[...(byAgent.get(bucket) ?? []),memory]);
    }
    for(const [agentId,episodes] of byAgent) {
      const slice=episodes.slice(-100);const allowed=new Set(slice.map(memory=>memory.id));
      const facts=await options.extractSemantic(slice);
      for(const fact of facts.slice(0,50)) {
        if(!fact.sourceIds.length || fact.sourceIds.some(id=>!allowed.has(id))) throw new Error('Consolidated memory contains ungrounded source IDs');
        await saveSemantic(store,{...fact,ownerId,agentId:agentId || undefined});
      }
    }
  }
  return {merged,archived};
}
