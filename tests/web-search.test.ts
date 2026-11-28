import {afterEach,expect,it,vi} from 'vitest';
import {generateText} from 'ai';
import {searchPublicWeb,supportsPublicSearch} from '../lib/web-search';
import type {ActionRecord,Store,Task,ToolAction} from '../lib/types';

vi.mock('ai',()=>({generateText:vi.fn()}));
vi.mock('../lib/config',()=>({modelSettings:async()=>({apiKey:'test-key',baseUrl:'https://api.openai.com/v1',model:'gpt-4.1'})}));
const task={ownerId:'u',id:'t',prompt:'private room instruction'} as Task;
const action:ToolAction={id:'a',agentId:'research',name:'web.search',args:{query:'Chinese restaurants Cambridge England',allowedDomains:['restaurant.example']}};
const store=(actions:ActionRecord[]=[])=>({list:async()=>actions}) as unknown as Store;
const mockSearch=vi.mocked(generateText);
afterEach(()=>vi.clearAllMocks());

it('returns only actual search links within the allowed scope, excluding text and private URLs',async()=>{
  mockSearch.mockResolvedValueOnce({
    text:'A fabricated https://restaurant.example/imagined-page',
    toolResults:[{toolName:'web_search',output:{action:{type:'search'},sources:[
      {type:'url',url:'https://restaurant.example/menu'}, {type:'url',url:'https://unrelated.example/'},{type:'url',url:'https://127.0.0.1/'},
    ]}}],
    sources:[{sourceType:'url',url:'https://restaurant.example/menu?utm_source=openai',title:'Menu'}],
  } as never);
  const result=await searchPublicWeb(store(),task,action);
  expect(result).toEqual({ok:true,output:{discoveryOnly:true,results:[{url:'https://restaurant.example/menu',title:'Menu'}]}});
  expect(mockSearch).toHaveBeenCalledWith(expect.objectContaining({prompt:action.args.query,maxRetries:0}));
});
it('never turns an answer without an executed web search into evidence',async()=>{
  mockSearch.mockResolvedValueOnce({toolResults:[],text:'https://restaurant.example'} as never);
  expect(await searchPublicWeb(store(),task,action)).toMatchObject({ok:false,uncertain:false});
});
it('reuses an identical receipt and bounds different searches per task',async()=>{
  const saved={ok:true,output:{discoveryOnly:true,results:[]}};
  const prior={id:'previous',taskId:task.id,action,result:saved} as ActionRecord;
  expect(await searchPublicWeb(store([prior]),task,action)).toBe(saved);
  expect(await searchPublicWeb(store([prior,{...prior,id:'second'}]),task,{...action,args:{query:'next query'}})).toMatchObject({ok:false});
  expect(mockSearch).not.toHaveBeenCalled();
});
it('keeps private input and other model credentials away from search',async()=>{
  expect(await searchPublicWeb(store(),task,{...action,args:{query:'contact me at jane@example.com'}})).toMatchObject({ok:false});
  expect(supportsPublicSearch({apiKey:'test',baseUrl:'https://api.openai.com.other.example/v1',model:'gpt-4.1',embeddingModel:'test'})).toBe(false);
  expect(mockSearch).not.toHaveBeenCalled();
});
