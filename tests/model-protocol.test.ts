import { afterEach,expect,it,vi } from 'vitest';
import { mkdtemp,readFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decide,type DecisionContext } from '../lib/model';
import { searchMemories } from '../lib/memory';
import { advanceTask } from '../lib/engine';
import { createStore } from '../lib/store';
import { seedWorkspace } from '../lib/seed';
import { authorizeAction,decideApproval } from '../lib/permissions';
import { stamp,type ActionRecord,type Approval,type Store,type Task,type Trace } from '../lib/types';
import { createAgentWorker } from '../sandbox/worker.mjs';
import * as sandboxTransport from '../lib/sandbox';
vi.mock('../lib/config',()=>({modelSettings:async()=>({model:'gpt-4.1',baseUrl:'https://model.example.test/v1',apiKey:'test-key',embeddingModel:'test'})}));
vi.mock('../lib/memory',async importOriginal=>({...await importOriginal<typeof import('../lib/memory')>(),searchMemories:vi.fn(async()=>[])}));
afterEach(()=>vi.unstubAllGlobals());
it('通过模型接口请求严格结构化决策，完整响应能够被执行器读取',async()=>{
  let sent:any;
  const answer={kind:'reply',message:'已读取真实工具回执',toolName:null,argsJson:null,targetAgentId:null,deliverable:null,wakeAt:null};
  vi.stubGlobal('fetch',vi.fn(async(_url,options)=>{
    const request=JSON.parse(options.body);sent??=request;
    if(request.response_format?.json_schema?.schema?.properties?.accepted)return Response.json({id:'review-test',object:'chat.completion',created:1,model:'gpt-4.1',choices:[{index:0,message:{role:'assistant',content:JSON.stringify({accepted:true,reason:'已完成请求',check:null,replanReason:null})},finish_reason:'stop'}]});
    return Response.json({id:'chat-test',object:'chat.completion',created:1,model:'gpt-4.1',choices:[{index:0,message:{role:'assistant',content:JSON.stringify(answer)},finish_reason:'stop'}],usage:{prompt_tokens:10,completion_tokens:10,total_tokens:20}});
  }));
  const agent={id:'a',name:'文件',role:'文件',instructions:'test',enabled:true};
  const context={task:{ownerId:'u',prompt:'测试',stack:[{agentId:'a',assignment:'test'}]},agent,room:{agentIds:['a']},agents:[agent],messages:[],tools:[]} as unknown as DecisionContext;
  expect(await decide({} as Store,context)).toEqual(answer);
  expect(sent.response_format.type).toBe('json_schema');
  expect(sent.response_format.json_schema.strict).toBe(true);
  expect(sent.response_format.json_schema.schema.required).toContain('kind');
});
it('向模型区分当前任务真实失败回执与会话历史中的工具文字',async()=>{
  let sent:any;
  const answer={kind:'reply',message:'真实检查失败，尚未确认',toolName:null,argsJson:null,targetAgentId:null,deliverable:null,wakeAt:null};
  vi.stubGlobal('fetch',vi.fn(async(_url,options)=>{
    const request=JSON.parse(options.body);sent??=request;
    if(request.response_format?.json_schema?.schema?.properties?.accepted)return Response.json({id:'review-test',object:'chat.completion',created:1,model:'gpt-4.1',choices:[{index:0,message:{role:'assistant',content:JSON.stringify({accepted:true,reason:'已如实说明失败',check:null,replanReason:null})},finish_reason:'stop'}]});
    return Response.json({id:'chat-evidence',object:'chat.completion',created:1,model:'gpt-4.1',choices:[{index:0,message:{role:'assistant',content:JSON.stringify(answer)},finish_reason:'stop'}]});
  }));
  const agent={id:'a',name:'文件',role:'文件',instructions:'test',enabled:true};
  const action={id:'current-action',taskId:'new-task',ownerId:'u',createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:01Z',action:{id:'current-action',name:'file.list',agentId:'a',args:{path:'notes'}},state:'completed',result:{ok:false,uncertain:false,output:'directory missing'}};
  const context={task:{id:'new-task',ownerId:'u',prompt:'重新检查目录',stack:[{agentId:'a',assignment:'重新检查目录'}]},agent,room:{agentIds:['a']},agents:[agent],tools:[],actions:[action],events:[{type:'tool_result',sequence:7,data:{actionId:'current-action'}}],messages:[{taskId:'old-task',role:'tool',agentId:'a',content:'旧任务目录存在'}]} as unknown as DecisionContext;
  await decide({} as Store,context);
  const prompt=JSON.parse(sent.messages.find((message:any)=>message.role==='user').content);
  expect(prompt['当前任务执行记录']).toEqual([expect.objectContaining({actionId:'current-action',agentId:'a',tool:'file.list',args:{path:'notes'},state:'completed',ok:false,uncertain:false,receiptSequence:7})]);
  expect(prompt['会话'][0].taskId).toBe('old-task');
});
it('回复前核验发现缺少实际查询时返回真实工具决策，不把背景信息编造成回执',async()=>{
  const requests:any[]=[];
  const draft={kind:'reply',message:'已查到用户偏好为简洁。',toolName:null,argsJson:null,targetAgentId:null,deliverable:null,wakeAt:null};
  vi.stubGlobal('fetch',vi.fn(async(_url,options)=>{
    requests.push(JSON.parse(options.body));
    const output=requests.length===1?draft:{accepted:false,reason:'本轮尚未查询已保存的偏好',check:{toolName:'memory.search',argsJson:'{"query":"写作偏好"}'},replanReason:null};
    return Response.json({id:'completion-check',object:'chat.completion',created:1,model:'gpt-4.1',choices:[{index:0,message:{role:'assistant',content:JSON.stringify(output)},finish_reason:'stop'}]});
  }));
  const agent={id:'a',name:'调研',role:'调研',instructions:'test',enabled:true};
  const context={task:{id:'t',ownerId:'u',prompt:'请查询我的写作偏好',stack:[{agentId:'a',assignment:'查询偏好'}]},agent,room:{agentIds:['a']},agents:[agent],messages:[],actions:[],events:[],tools:[{name:'memory.search',description:'查询已保存的记忆'}]} as unknown as DecisionContext;
  const decision=await decide({} as Store,context);
  expect(decision).toMatchObject({kind:'tool',toolName:'memory.search',argsJson:'{"query":"写作偏好"}'});
  expect(requests).toHaveLength(2);
  const review=JSON.parse(requests[1].messages.find((message:any)=>message.role==='user').content);
  expect(review['当前任务执行记录']).toEqual([]);
  expect(review['参考记忆']).toBeUndefined();
});

const completedDraft={kind:'reply',message:'已完成全部查询并确认结果。',toolName:null,argsJson:null,targetAgentId:null,deliverable:null,wakeAt:null};
function reviewContext(toolNames:string[]=['memory.search']):DecisionContext{
  const agent={id:'a',name:'调研',role:'调研',instructions:'test',enabled:true};
  return {task:{id:'review-task',ownerId:'u',prompt:'查询保存的偏好',stack:[{agentId:'a',assignment:'查询偏好'}]},agent,room:{agentIds:['a']},agents:[agent],messages:[],actions:[],events:[],tools:toolNames.map(name=>({name,description:name}))} as unknown as DecisionContext;
}
function stubCompletionReview(review:unknown,draft:unknown=completedDraft){
  const requests:any[]=[];
  vi.stubGlobal('fetch',vi.fn(async(_url,options)=>{
    const request=JSON.parse(options.body);requests.push(request);
    const isReview=!!request.response_format?.json_schema?.schema?.properties?.accepted;
    if(isReview&&review instanceof Response)return review.clone();
    return Response.json({id:'review-boundary',object:'chat.completion',created:1,model:'gpt-4.1',choices:[{index:0,message:{role:'assistant',content:JSON.stringify(isReview?{replanReason:null,...review as object}:draft)},finish_reason:'stop'}]});
  }));
  return requests;
}

const jobPrompt='@管家 帮我找3个英国在招的初级 AI Agent 或全栈开发岗位，附上申请链接，整理一张对比表，再给我一周的准备计划。';
const stoppedResearch={...completedDraft,message:'Indeed 和 LinkedIn 访问受限，是否同意改用其他招聘平台？'};
function blockedJobContext(){
  const context=reviewContext(['browser.open','browser.snapshot']);
  context.task.prompt=jobPrompt;
  context.task.stack=[{agentId:'steward',assignment:jobPrompt},{agentId:'a',assignment:'调研三个英国在招的初级岗位'}];
  context.actions=['https://uk.indeed.com/jobs?q=junior','https://uk.linkedin.com/jobs'].map((url,index)=>({
    ...stamp('u','job-read-'+index),taskId:context.task.id,action:{id:'job-read-'+index,name:'browser.open',args:{url},agentId:'a'},
    state:'completed',result:index===0?{ok:true,output:{url,title:'Request Blocked',text:'Access denied',navigation:{httpStatus:200}}}:{ok:false,output:{url,error:'HTTP 429',navigation:{httpStatus:429}}},
  }));
  return context;
}
const stopReview={accepted:true,reason:'两个来源失败，已说明原因',check:null,replanReason:null,requestedJobPages:3,verifiedJobPageUrls:[] as string[],sourcePolicy:'open_public',partialDelivery:null, facts:[] as {entity:string;field:string;home:string;sourceUrl:string;quote:string}[]};

function pageMetadataContext(){
  const context=reviewContext(['browser.open','file.read']);
  const urls=['https://archive.example/volume-one','https://archive.example/volume-two'];
  const titles=['Catalog of Tides','Index of Shadows'];
  context.task.prompt='分别读两个链接的页面标题和实际来源，比较后写入笔记再读回确认。';
  context.task.stack[0].assignment=context.task.prompt;
  context.actions=urls.map((url,i)=>({
    ...stamp('u','page-'+i),taskId:context.task.id,
    action:{id:'page-'+i,agentId:'a',name:'browser.open',args:{url}},
    state:'completed',result:{ok:true,output:{url,title:titles[i],text:i?'A heading different from the tab title.':'',navigation:{httpStatus:200}}},
  }));
  const facts=urls.flatMap((url,i)=>[
    {entity:url,field:'页面标题',home:null,sourceUrl:url,quote:titles[i]},
    {entity:url,field:'来源地址',home:null,sourceUrl:url,quote:null},
  ]);
  return {context,urls,titles,review:{...stopReview,webScope:'public_facts',sourcePolicy:'exact_pages',facts}};
}

it('两个页面分别以导航回执的标题和最终 URL 为证，标题不必出现在正文',async()=>{
  const {context,urls,titles,review}=pageMetadataContext();
  context.task.prompt='分别读两个链接的页面标题和实际来源。';
  context.task.stack[0].assignment=context.task.prompt;
  const draft={...completedDraft,message:`${titles[0]} — ${urls[0]}\n${titles[1]} — ${urls[1]}`};
  stubCompletionReview(review,draft);
  expect(await decide({} as Store,context)).toEqual(draft);
});

it.each(['swapped title','redirect','blocked','empty title','failed receipt'])('错误或无法核实的页面元数据保持未确认：%s',async variant=>{
  const {context,urls,titles,review}=pageMetadataContext();
  const first=context.actions![0].result!,page=first.output as {url:string;title:string;navigation:{httpStatus:number}};
  if(variant==='swapped title')review.facts[0].quote=titles[1];
  if(variant==='redirect')page.url='https://different.example/account/';
  if(variant==='blocked')page.navigation.httpStatus=403;
  if(variant==='empty title')page.title='';
  if(variant==='failed receipt')first.ok=false;
  stubCompletionReview(review,{...completedDraft,message:titles[0]+' '+urls[0]});
  expect((await decide({} as Store,context)).completionRejected).toBeTruthy();
});

it('网页元数据齐全时仍须按独立核验补做已要求的文件复读',async()=>{
  const {context,review}=pageMetadataContext();
  stubCompletionReview({...review,accepted:false,reason:'还缺写后读回的回执',check:{toolName:'file.read',argsJson:'{"path":"notes.md"}'}});
  expect(await decide({} as Store,context)).toMatchObject({kind:'tool',toolName:'file.read',argsJson:'{"path":"notes.md"}'});
});

const vacancyFacts=(url:string)=>Object.entries({role:'Developer',eligibility:'Junior',location:'London',apply:'Apply now'}).map(([field,quote])=>({entity:url,field,home:new URL(url).origin,sourceUrl:url,quote}));
function indexedVacanciesContext(){
  const context=blockedJobContext(),template=context.actions![0];
  const rows=[
    {title:'Junior Software Engineer',location:'London',url:'https://employer.example/jobs/full'},
    {title:'Graduate Applied AI Engineer',location:'United Kingdom',url:'https://employer.example/jobs/blank'},
    {title:'Software Engineer, Agent (New Grad)',location:'London',url:'https://employer.example/jobs/agent'},
    {title:'Graduate Data Engineer',location:'London',url:'https://employer.example/jobs/data'},
    {title:'Junior AI Agent Engineer',location:'New York',url:'https://employer.example/jobs/ny'},
  ];
  function observe(url:string,output:object){
    context.actions!.push({...template,id:'row-'+context.actions!.length,action:{...template.action,args:{url}},result:{ok:true,output:{url,...output}}});
  }
  observe('https://boards-api.greenhouse.io/v1/boards/example/jobs',{discoveryOnly:true,results:rows});
  observe(rows[0].url,{title:'Job Application for Junior Software Engineer at Example',text:'Junior Software Engineer\nLondon\nYou will work across the full stack, developing Python services and React interfaces.\nWe welcome graduates.',elements:[{tag:'button',label:'Apply'}]});
  observe(rows[1].url,{title:'Graduate Applied AI Engineer @ Test',text:'',elements:[]});
  return {context,rows,observe};
}

it('审查误报 0 岗时，保留已开详情的全栈岗位，先打开索引里尚未访问的合适岗位，然后只重读一次空正文',async()=>{
  const {context,rows,observe}=indexedVacanciesContext();
  const review={...stopReview,webScope:'open_uk_vacancies'};
  stubCompletionReview(review);
  const first=await decide({} as Store,context);
  expect(JSON.parse(first.argsJson!).url).toBe(rows[2].url);
  observe(rows[2].url,{title:rows[2].title+' @ Example',text:rows[2].title+'\nDesign and deliver production-grade AI agents for customers.\nLondon',elements:[{tag:'a',label:'Apply for this Job',href:rows[2].url+'/application'}]});
  const second=await decide({} as Store,context);
  expect(JSON.parse(second.argsJson!).url).toBe(rows[1].url);
  observe(rows[1].url,{title:rows[1].title+' @ Test',text:rows[1].title+'\nYou will ship agents, integrations, data pipelines and evals across the business.\nLondon',elements:[{tag:'a',label:'Application',href:rows[1].url+'/application'}]});
  const result=await decide({} as Store,context);
  expect(result.kind).toBe('reply');
  for(const row of rows.slice(0,3))expect(result.message).toContain(row.url);
  expect(result.message).not.toContain(rows[3].url);expect(result.message).not.toContain(rows[4].url);
});

function materialContext(){
  const {context,rows,observe}=indexedVacanciesContext();
  for(const row of [rows[1],rows[2]])observe(row.url,{title:row.title+' @ Example',text:row.title+'\nLondon\nWe design and deliver production-grade AI agents for customers.',elements:[{tag:'a',label:'Application',href:row.url+'/application'}]});
  context.agent={...context.agent,id:'u-steward',slug:'steward',ownerId:'u'};
  const files={...context.agent,id:'u-files',slug:'files',name:'文件'};
  context.agents=[context.agent,files];context.task.stack=[{agentId:context.agent.id,assignment:context.task.prompt}];
  context.room.agentIds=context.agents.map(a=>a.id);
  return {context,urls:rows.slice(0,3).map(r=>r.url)};
}
it('三岗已查齐而表格和七天计划未交付时，管家主动转交文件助手并携带三个真实来源',async()=>{
  const {context,urls}=materialContext();
  const requests=stubDecisionSequence([completedDraft,{...stopReview,webScope:'open_uk_vacancies',accepted:false,reason:'没有表格和七天计划',replanReason:null}]);
  const result=await decide({} as Store,context);
  expect(result.kind).toBe('handoff');expect(result.targetAgentId).toBe('u-files');
  expect(result.deliverable?.summary).toContain('七天');
  for(const url of urls)expect(result.deliverable?.facts.join('\n')).toContain(url);
  expect(requests.length).toBeLessThan(2);
});

it('从查实三岗到转交、真实写文件、附件返回和根角色完成，全程不重查网页或借用其他任务文件',async()=>{
  const store=await createStore({dataDir:'memory://'}),dir=await mkdtemp(join(tmpdir(),'roost-handoff-material-'));
  const worker=createAgentWorker({workspace:dir});
  const transport=vi.spyOn(sandboxTransport,'executeSandboxTool').mockImplementation(request=>worker.execute(request.name,request.args));
  try{
    await seedWorkspace(store,'u');
    const {context,urls}=materialContext();
    const task:Task={...stamp('u','material-e2e'),roomId:'u-welcome',requestId:'material-e2e',prompt:jobPrompt,stack:[{agentId:'u-steward',assignment:jobPrompt}],status:'queued',turns:0,maxTurns:12,evaluation:true,cancelRequested:false};
    await store.put('task',task);
    for(const record of context.actions!)await store.put('action',{...record,taskId:task.id,action:{...record.action,agentId:'u-research'}});
    await store.put('artifact',{...stamp('u','prior-output'),taskId:'some-other-task',agentId:'u-files',path:'previous.md',name:'previous.md',size:10,mimeType:'text/markdown'});
    const body=['| 岗位 | 申请链接 |','| --- | --- |',...urls.map((url,i)=>`| 岗位 ${i+1} | ${url} |`),...Array.from({length:7},(_,i)=>`第 ${i+1} 天：完成面试练习 ${i+1}。`)].join('\n');
    const checked={...stopReview,webScope:'source_limited_or_other',accepted:true,reason:'已读到本任务的真实文件和完整材料'};
    const requests=stubDecisionSequence([completedDraft,{message:body},checked,checked]);
    const step=()=>advanceTask(store,'u',task.id);
    expect((await step()).status).toBe('running');expect(requests).toHaveLength(0);
    expect((await store.get<Task>('task',task.id,'u'))?.stack.at(-1)?.agentId).toBe('u-files');
    expect((await step()).status).toBe('running');
    expect(await readFile(join(dir,'artifacts',task.id,'岗位对比与准备.md'),'utf8')).toBe(body);
    expect((await step()).status).toBe('running');
    expect((await step()).status).toBe('completed');
    const result=await store.get<Task>('task',task.id,'u');
    expect(result?.result).toBe(body);
    const [artifact]=(await store.list<any>('artifact','u')).filter(a=>a.taskId===task.id);
    const final=(await store.list<any>('message','u')).find(m=>m.taskId===task.id&&m.agentId==='u-steward'&&m.id.endsWith('-reply'));
    expect(final.attachments).toEqual([artifact.id]);expect(final.attachments).not.toContain('prior-output');
    expect(transport.mock.calls.map(([action])=>action.name)).toEqual(['file.write']);expect(requests).toHaveLength(4);
  }finally{transport.mockRestore();await worker.close();await store.close();await rm(dir,{recursive:true,force:true});}
});

const venueA='https://first.example',venueB='https://second.example';
function venueContext(){
  const context=blockedJobContext();
  context.task.prompt='周六去甲馆和乙馆。各自票价、是否需要预约、关门时间？给我官网链接。';
  context.task.stack=[{agentId:'a',assignment:context.task.prompt}];
  const template=context.actions![0];
  const page=(url:string,title:string,text:string,ok:boolean):ActionRecord=>({...template,id:url,action:{...template.action,args:{url}},result:{ok,output:{url,title,text,elements:[]}}});
  context.actions=[page(venueA+'/visitor','Forbidden','Access denied',false),page(venueB+'/visit','Visit','Free entry. Closing at 18:00.',true)];
  return context;
}
const venueCheck=(entity:string,field:string,home:string,quote:string|null)=>({entity,field,home,sourceUrl:quote?home+'/visit':null,quote});
const venueReview={...stopReview,webScope:'public_facts',sourcePolicy:'official_sites',requestedJobPages:null,
  facts:[...['价格','预订','时间'].map(field=>venueCheck('甲',field,venueA,null)),venueCheck('乙','价格',venueB,'Free entry'),venueCheck('乙','预订',venueB,'Booking not required'),venueCheck('乙','时间',venueB,'Closing at 18:00')]};

it('多对象调研遇到单一受限路径：自动从该机构未尝试的官方首页继续',async()=>{
  stubCompletionReview(venueReview,{...completedDraft,message:'甲馆访问受限，是否同意换来源？乙馆免费。'});
  const next=await decide({} as Store,venueContext());
  expect(next.toolName).toBe('browser.open');expect(JSON.parse(next.argsJson!).url).toBe(venueA+'/');
});

it('在限定精确页面时不猜其他来源，缺少预约原文则保留已有价格和时间、报告未完成',async()=>{
  const context=venueContext();
  context.task.prompt='只检查我给的两个具体链接，不访问其他页面。比较门票、预约与关门时间。';
  context.task.stack[0].assignment=context.task.prompt;
  stubCompletionReview({...venueReview,sourcePolicy:'exact_pages'},completedDraft);
  const result=await decide({} as Store,context);
  expect(result.kind).toBe('reply');expect(result.completionRejected).toBeTruthy();
  expect(result.message).toContain('Free entry');expect(result.message).toContain('Closing at 18:00');
  expect(result.message).toContain('预订');expect(result.message).not.toContain('Booking not required');
});

it('调研子角色不因父角色尚欠对比表和计划而使全任务失败',async()=>{
  const context=blockedJobContext();
  const requests=stubCompletionReview({...stopReview,webScope:'open_uk_vacancies',accepted:false,reason:'子角色已查三个岗位但尚未完成管家的七天计划。',check:null,verifiedJobPageUrls:[]});
  const result=await decide({} as Store,context);
  expect(result.completionRejected).toBeUndefined();
  const role=JSON.parse(requests[1].messages.find((m:any)=>m.role==='user').content);
  expect(role['需求']).toBe(context.task.stack.at(-1)!.assignment);
});

it('在招岗位未取得任何详情时，即使核验误将说明失败视为完成，也会继续打开未尝试的雇主招聘来源',async()=>{
  const context=blockedJobContext();
  const requests=stubCompletionReview({...stopReview,webScope:'open_uk_vacancies'},stoppedResearch);
  const result=await decide({} as Store,context);
  expect(result.kind).toBe('tool');
  expect(result.toolName).toBe('browser.open');
  const args=JSON.parse(result.argsJson!);
  expect(new URL(args.url).hostname).toBe('boards-api.greenhouse.io');
  expect(requests).toHaveLength(2);
  const review=JSON.parse(requests[1].messages.find((message:any)=>message.role==='user').content);
  expect(review['受限网页']).toEqual(context.actions!.map(action=>action.action.args.url));
});

it('核验提出重复打开受限页面时，改用未尝试的只读来源',async()=>{
  const context=blockedJobContext();
  const argsJson=JSON.stringify(context.actions![0].action.args);
  stubCompletionReview({...stopReview,accepted:false,reason:'还缺岗位证据',check:{toolName:'browser.open',argsJson},webScope:'open_uk_vacancies'},stoppedResearch);
  const result=await decide({} as Store,context);
  expect(result.toolName).toBe('browser.open');
  expect(JSON.parse(result.argsJson!).url).not.toBe(context.actions![0].action.args.url);
});

it('商家搜索只找到线索时，先打开来源再推荐',async()=>{
  const context=reviewContext(['web.search','browser.open']);
  context.task.prompt='找一家剑桥的中餐馆';
  context.task.stack=[{agentId:'a',assignment:context.task.prompt}];
  context.task.turns=2;context.task.maxTurns=12;
  const url='https://restaurant.example/menu';
  context.actions=[{...stamp('u','search'),taskId:context.task.id,state:'completed',
    action:{id:'search',agentId:'a',name:'web.search',args:{query:'Cambridge Chinese restaurant'}},
    result:{ok:true,output:{discoveryOnly:true,results:[{url}]}}}];
  stubCompletionReview({...stopReview,webScope:'public_facts',accepted:false,check:null,facts:[],reason:'还没有实际打开餐馆页面'});
  const decision=await decide({} as Store,context);
  expect(decision).toMatchObject({kind:'tool',toolName:'browser.open'});
  expect(JSON.parse(decision.argsJson!)).toEqual({url});
});

it('核验能从本任务的网页回执引用地址和菜品，即使原来的群消息未提供正文',async()=>{
  const context=reviewContext(['browser.open']);
  context.task.prompt='帮我找一家剑桥的中餐馆';
  context.task.stack=[{agentId:'a',assignment:context.task.prompt}];
  context.task.turns=5;context.task.maxTurns=12;
  const url='https://example-restaurant.test/';
  const lines=['30 Bridge Street, Cambridge','Mapo "Tofu"'];
  context.actions=[{...stamp('u','lookup'),taskId:context.task.id,state:'completed',
    action:{id:'lookup',agentId:'a',name:'web.search',args:{query:'Cambridge restaurant'}},
    result:{ok:true,output:{discoveryOnly:true,results:[{url}]}}},{...stamp('u','open'),taskId:context.task.id,state:'completed',
    action:{id:'open',agentId:'a',name:'browser.open',args:{url}},
    result:{ok:true,output:{url,title:'Market Restaurant',text:lines.join('\n'),navigation:{httpStatus:200}}}}];
  const draft={...completedDraft,message:'推荐 Market Restaurant，位于剑桥 30 Bridge Street，菜单上有麻婆豆腐。'};
  const facts=['地址','菜单特色'].map((field,i)=>({entity:'Market Restaurant',field,home:url,evidence:['P1 L1 30 Bridge Street Cambridge','P1 L2 Mapo Tofu'][i]}));
  const requests=stubCompletionReview({...stopReview,webScope:'public_facts',sourcePolicy:'open_public',simpleVenueRecommendation:true,facts},draft);
  const result=await decide({} as Store,context);
  expect(result.message).toContain('30 Bridge Street, Cambridge');
  expect(result.message).toContain('Mapo "Tofu"');
  expect(result.completionRejected).toBeUndefined();
  const receipt=JSON.parse(requests[1].messages.find((m:any)=>m.role==='user').content)['已打开的网页正文'][0];
  expect(receipt.url).toBe(url);
  expect(receipt.lines).toContain('L1 '+lines[0]);
});

it('用户限定来源时允许如实说明受限，不擅自转向其他网站',async()=>{
  const context=blockedJobContext();
  context.task.prompt='仅核实上面两个网站是否能访问。';
  context.task.stack.at(-1)!.assignment=context.task.prompt;
  const draft={...completedDraft,message:'Indeed 返回拦截页，LinkedIn 返回 HTTP 429。'};
  stubCompletionReview({...stopReview,webScope:'source_limited_or_other'},draft);
  expect(await decide({} as Store,context)).toEqual(draft);
});

it('未打开、返回拦截或仅命中索引的地址不能充当已核实的岗位详情',async()=>{
  const context=blockedJobContext();
  const url='https://boards-api.greenhouse.io/v1/boards/fosphamarketing/jobs';
  const index=context.actions![0];
  context.actions!.push({...index,id:'index',action:{...index.action,args:{url}},result:{ok:true,output:{url,text:'Junior Software Engineer',discoveryOnly:true,results:[{url:'https://jobs.example.org/123'}]}}});
  stubCompletionReview({...stopReview,webScope:'open_uk_vacancies',verifiedJobPageUrls:[url,context.actions![0].action.args.url,'https://jobs.example.org/123']});
  const result=await decide({} as Store,context);
  expect(result.kind).toBe('tool');
  expect(JSON.parse(result.argsJson!).url).not.toBe(url);
});

it('在同一任务打开足够的独立岗位详情后可以交付调研结果',async()=>{
  const context=blockedJobContext();
  const template=context.actions![0];
  const urls=[1,2,3].map(id=>'https://employer.example/jobs/'+id);
  for(const url of urls)context.actions!.push({...template,id:url,action:{...template.action,args:{url}},result:{ok:true,output:{url,text:'London, junior software developer. Apply now.'}}});
  stubCompletionReview({...stopReview,webScope:'open_uk_vacancies',verifiedJobPageUrls:urls,facts:urls.flatMap(vacancyFacts)});
  expect(await decide({} as Store,context)).toEqual(completedDraft);
});

it('中介提供的自费培训报名即使有申请入口也不能充当受雇岗位',async()=>{
  const context=blockedJobContext(),url='https://recruiter.example/jobs/trainee';
  const first=context.actions![0];
  context.actions!.push({...first,id:url,action:{...first.action,args:{url}},result:{ok:true,output:{url,text:'London, Junior Software Developer. Apply now for this self-funded training programme. Fees apply.'}}});
  stubCompletionReview({...stopReview,webScope:'open_uk_vacancies',requestedJobPages:1,verifiedJobPageUrls:[url],facts:vacancyFacts(url)});
  const result=await decide({} as Store,context);
  expect(result.toolName).toBe('browser.open');
  expect(JSON.parse(result.argsJson!).jobKeywords).toContain('grad');
});

it('可从已经读取的官方首页导航继续找字段，不重复失败地址或挑选外站广告',async()=>{
  const context=venueContext();
  const template=context.actions![0];
  const home=venueA+'/',details=venueA+'/tickets';
  context.actions!.push({...template,action:{...template.action,args:{url:home}},result:{ok:true,output:{url:home,text:'Welcome.',elements:[{label:'Tickets',href:'https://external.example/coupons'},{label:'Admission tickets',href:details}]}}});
  stubCompletionReview({...venueReview,facts:[venueCheck('甲','预订',venueA,null)]},completedDraft);
  const result=await decide({} as Store,context);
  expect(result.toolName).toBe('browser.open');expect(JSON.parse(result.argsJson!).url).toBe(details);
});

it('不限来源且机构首页也失败后，要求一次不同发布方的具体公开线索，访问过独立来源后不再触发',async()=>{
  const context=venueContext(),template=context.actions![0];
  for(const home of [venueA,venueB])context.actions!.push({...template,action:{...template.action,args:{url:home+'/'}},result:{ok:false,output:{url:home+'/',title:'Forbidden'}}});
  const review={...venueReview,sourcePolicy:'open_public'};
  const alt='https://independent.example/listings/venue-a';
  const requests=stubDecisionSequence([completedDraft,review,{url:alt,publisher:'公立资料馆'}]);
  const next=await decide({} as Store,context);
  expect(next.toolName).toBe('browser.open');expect(JSON.parse(next.argsJson!).url).toBe(alt);expect(requests).toHaveLength(3);
  context.actions!.push({...template,action:{...template.action,args:{url:alt}},result:{ok:false,output:{url:alt,title:'Forbidden'}}});
  const last=stubDecisionSequence([completedDraft,review]);
  expect((await decide({} as Store,context)).completionRejected).toBeTruthy();
  expect(last).toHaveLength(2);
});

it('第三方资料写成主体官网时只修正文案，沿用相同的实际来源',async()=>{
  const context=venueContext();const url=venueB+'/visit';
  const wrong={...completedDraft,message:'两家馆的官网均已打开。'};
  const corrected={...completedDraft,message:'乙机构发布的场馆介绍页列出免费入场。'};
  const review={...stopReview,webScope:'public_facts',sourcePolicy:'open_public',facts:[venueCheck('乙','价格',venueB,'Free entry')]};
  const requests=stubDecisionSequence([wrong,{...review,accepted:false,replanReason:'misattributed_source',reason:'实际发布者是乙机构，非场馆。'},corrected,{...review,reason:'来源身份已纠正'}]);
  expect(await decide({} as Store,context)).toEqual(corrected);expect(requests).toHaveLength(4);
  expect(JSON.stringify(requests[2].messages)).toContain(url);
});

it('已完成三岗调研的子角色，即使核验误追问父角色的计划，也能交回详情而不终止任务',async()=>{
  const context=blockedJobContext(),first=context.actions![0];
  const urls=[1,2,3].map(id=>'https://our-company.example/jobs/'+id);
  for(const url of urls)context.actions!.push({...first,id:url,action:{...first.action,args:{url}},result:{ok:true,output:{url,text:'London, Junior Full Stack Developer. Apply now.'}}});
  const draft={...completedDraft,message:'三个岗位的申请链接如下：'+urls.join('、')};
  stubCompletionReview({...stopReview,webScope:'open_uk_vacancies',accepted:false,reason:'调研完成，尚缺父角色负责的准备计划',verifiedJobPageUrls:urls,facts:urls.flatMap(vacancyFacts)},draft);
  const result=await decide({} as Store,context);
  expect(result.kind).toBe('reply');expect(result.completionRejected).toBeUndefined();
  expect(result.message).toContain(draft.message);
});

it.each([true,false])('全部备用目录尝试后保留部分表格、计划和真实详情，根角色不标完整成功 (root=%s)',async root=>{
  const context=blockedJobContext();
  if(root)context.task.stack=[{agentId:'a',assignment:jobPrompt}];
  const first=context.actions![0];
  const urls=['https://boards-api.greenhouse.io/v1/boards/fosphamarketing/jobs','https://api.ashbyhq.com/posting-api/job-board/Resonance','https://api.ashbyhq.com/posting-api/job-board/Sierra','https://boards-api.greenhouse.io/v1/boards/graphcore/jobs','https://api.lever.co/v0/postings/bloomon?mode=json','https://api.ashbyhq.com/posting-api/job-board/elevenlabs'];
  for(const url of urls)context.actions!.push({...first,id:url,action:{...first.action,args:{url}},result:{ok:true,output:{url,discoveryOnly:true,results:[]}}});
  const found='https://employer.example/jobs/123';
  context.actions!.push({...first,id:found,action:{...first.action,args:{url:found}},result:{ok:true,output:{url:found,text:'London, Junior Full Stack Developer. Apply now.'}}});
  const partial={...completedDraft,message:'仅确认一岗。\n| 公司 | 岗位 | 地点 |\n| Example | Junior Full Stack Engineer | London |\n第 1 天：复习 TypeScript。'};
  stubCompletionReview({...stopReview,webScope:'open_uk_vacancies',verifiedJobPageUrls:[found],facts:vacancyFacts(found),partialDelivery:partial.message},partial);
  const result=await decide({} as Store,context);
  expect(result.message).toContain(partial.message);
  expect(result.message).toContain('1 个');
  expect(result.message).toContain(found);
  if(root)expect(result.completionRejected).toBeTruthy();
  else expect(result.completionRejected).toBeUndefined();
});

it('调研已交回但要求的文件交付尚未进行时，核验让管家实际转交文件角色',async()=>{
  const context=reviewContext(['browser.open','file.write']);
  context.task.prompt='调研岗位后请文件助手制作对比表和七天计划。';
  context.task.stack[0].assignment=context.task.prompt;
  const files={...context.agent,id:'b',name:'文件'};
  context.agents.push(files);context.room.agentIds.push(files.id);
  const missing={accepted:false,reason:'用户要求文件助手生成对比表和七天计划，调研已返回，尚无文件交付。',check:null,replanReason:'missing_handoff'};
  const handOff={...completedDraft,kind:'handoff',message:'请整理已查实的岗位',targetAgentId:'b',deliverable:{summary:'用上一步的岗位证据整理对比表和七天计划',facts:['调研已返回'],artifactIds:[]}};
  const requests=stubDecisionSequence([completedDraft,missing,handOff]);
  expect(await decide({} as Store,context)).toEqual(handOff);
  expect(requests).toHaveLength(3);
});

it('核验不能启用当前角色未开放的只读工具，也不能返回原来的成功草稿',async()=>{
  stubCompletionReview({accepted:false,reason:'没有实际记忆查询回执',check:{toolName:'memory.search',argsJson:'{"query":"偏好"}'}});
  const result=await decide({} as Store,reviewContext([]));
  expect(result.kind).toBe('reply');expect(result.toolName).toBeNull();
  expect(result.message).toContain('目前还不能确认已完成');
  expect(result.message).not.toContain(completedDraft.message);
  expect(result).toHaveProperty('completionRejected','没有实际记忆查询回执');
});

it('核验认为缺少证据又没有安全补查方式时明确报告未确认',async()=>{
  const requests=stubCompletionReview({accepted:false,reason:'当前没有可验证的文件交付',check:null});
  const result=await decide({} as Store,reviewContext());
  expect(result).toMatchObject({kind:'reply',toolName:null,message:'目前还不能确认已完成：当前没有可验证的文件交付'});
  expect(result).toHaveProperty('completionRejected','当前没有可验证的文件交付');
  expect(requests).toHaveLength(2);
});

it('即使普通工具列表允许写入，核验协议也拒绝写动作',async()=>{
  const requests=stubCompletionReview({accepted:false,reason:'要求再写一次',check:{toolName:'calendar.create',argsJson:'{"title":"duplicate","dueAt":"2099-01-01T09:00:00Z"}'}});
  await expect(decide({} as Store,reviewContext(['calendar.create']))).rejects.toThrow();
  expect(requests).toHaveLength(2);
});

it.each(['{','null','[]','"query"'])('核验参数 %s 不是合法对象时不返回可执行或已完成决策',async argsJson=>{
  stubCompletionReview({accepted:false,reason:'需要实际查询',check:{toolName:'memory.search',argsJson}});
  await expect(decide({} as Store,reviewContext())).rejects.toThrow();
});

it('核验服务失败时向上报告失败，绝不放行未经核验的完成草稿',async()=>{
  const requests=stubCompletionReview(Response.json({error:{message:'Review rejected',type:'invalid_request_error'}},{status:400}));
  await expect(decide({} as Store,reviewContext())).rejects.toThrow();
  expect(requests).toHaveLength(2);
});

it.each(['','   '])('核验拒绝原因 %s 为空白时不能生成假完成决策',async reason=>{
  stubCompletionReview({accepted:false,reason,check:null});
  await expect(decide({} as Store,reviewContext())).rejects.toThrow();
});

it('非回复决策保持原执行路径，不把写动作交给核验模型另做一次',async()=>{
  const tool={...completedDraft,kind:'tool',toolName:'file.write',argsJson:'{"path":"report.txt","content":"report"}'};
  const requests=stubCompletionReview({accepted:false,reason:'unused',check:null},tool);
  expect(await decide({} as Store,reviewContext(['file.write']))).toEqual(tool);
  expect(requests).toHaveLength(1);
});

it('独立核验收到真实任务信息和草稿，但没有自动注入的参考记忆',async()=>{
  vi.mocked(searchMemories).mockResolvedValueOnce([{id:'background-memory',kind:'semantic',content:'BACKGROUND_ONLY_PRIVATE_FACT',sourceIds:['prior-message']} as any]);
  const requests=stubCompletionReview({accepted:true,reason:'仅解释先前结果',check:null});
  const context=reviewContext();
  context.messages=[{role:'assistant',taskId:'prior-task',agentId:'a',content:'之前已选择 A'} as any];
  expect(await decide({} as Store,context)).toEqual(completedDraft);
  const initial=JSON.parse(requests[0].messages.find((message:any)=>message.role==='user').content);
  const review=JSON.parse(requests[1].messages.find((message:any)=>message.role==='user').content);
  expect(initial['参考记忆'][0].content).toBe('BACKGROUND_ONLY_PRIVATE_FACT');
  expect(review).not.toHaveProperty('参考记忆');
  expect(JSON.stringify(review)).not.toContain('BACKGROUND_ONLY_PRIVATE_FACT');
  expect(review['会话'][0].taskId).toBe('prior-task');
  expect(review['回复草稿']).toBe(completedDraft.message);
});

const approvalDraft={...completedDraft,message:'second.txt 存在，但没有删除授权。请问是否提交删除审批？'};
const missingApproval={accepted:false,reason:'用户已明确要求删除 second.txt，路径参数完整；回复仅询问是否提交审批，遗漏了正常工具请求。',check:null,replanReason:'missing_approval_request'};
const deleteDecision={...completedDraft,kind:'tool',message:'提交指定文件的删除审批',toolName:'file.delete',argsJson:'{"path":"second.txt"}'};
function approvalContext(){
  const context=reviewContext(['file.list','file.delete']);
  context.task.prompt='请准备删除 second.txt；已有授权仅针对 first.txt，不能套用到 second.txt。';
  context.task.stack[0].assignment=context.task.prompt;
  return context;
}
function stubDecisionSequence(outputs:unknown[]){
  const requests:any[]=[];
  vi.stubGlobal('fetch',vi.fn(async(_url,options)=>{
    requests.push(JSON.parse(options.body));
    const output=outputs[requests.length-1];
    if(output===undefined)throw new Error('模型调用超过预设的有界序列');
    if(output instanceof Response)return output.clone();
    return Response.json({id:'approval-replan',object:'chat.completion',created:1,model:'gpt-4.1',choices:[{index:0,message:{role:'assistant',content:JSON.stringify(output)},finish_reason:'stop'}]});
  }));
  return requests;
}

it('仅明确的完整参数审批遗漏触发一次普通规划，核验协议仍只允许只读工具',async()=>{
  const requests=stubDecisionSequence([approvalDraft,missingApproval,deleteDecision]);
  expect(await decide({} as Store,approvalContext())).toEqual(deleteDecision);
  expect(requests).toHaveLength(3);
  expect(requests[2].response_format).toEqual(requests[0].response_format);
  const schema=requests[1].response_format.json_schema;
  expect(schema.strict).toBe(true);
  expect(schema.schema.required).toContain('replanReason');
  expect(schema.schema.properties.check.anyOf[0].properties.toolName.enum).toEqual(['memory.search','file.list','file.read','calendar.list','artifact.read','browser.open','browser.snapshot']);
  const retry=JSON.parse(requests[2].messages.find((message:any)=>message.role==='user').content);
  expect(retry['审批请求遗漏反馈']).toEqual({reason:missingApproval.reason,draft:approvalDraft.message});
  expect(retry['需求']).toBe(approvalContext().task.prompt);
  expect(retry['当前任务执行记录']).toEqual([]);
  const initialSystem=requests[0].messages.find((message:any)=>message.role==='system').content;
  const reviewSystem=requests[1].messages.find((message:any)=>message.role==='system').content;
  expect(initialSystem).toContain('缺少审批不等于缺少操作参数');
  expect(reviewSystem).toContain('missing_approval_request');
  expect(reviewSystem).toContain('参数完整');
});

it('审批遗漏重规划后仍只文字询问时再次核验并停止，不无限重试或标记完成',async()=>{
  const requests=stubDecisionSequence([approvalDraft,missingApproval,approvalDraft,missingApproval]);
  const result=await decide({} as Store,approvalContext());
  expect(requests).toHaveLength(4);
  expect(result).toMatchObject({kind:'reply',completionRejected:missingApproval.reason});
  expect(result.message).toBe('目前还不能确认已完成：'+missingApproval.reason);
});

it('重规划发现真实缺失参数时可经独立核验交回用户补充',async()=>{
  const clarification={...completedDraft,message:'second.txt 有两个同名位置，请提供需要删除的相对路径。'};
  const requests=stubDecisionSequence([approvalDraft,missingApproval,clarification,{accepted:true,reason:'真实缺少目标路径，需用户补充',check:null,replanReason:null}]);
  expect(await decide({} as Store,approvalContext())).toEqual(clarification);
  expect(requests).toHaveLength(4);
  const finalReview=JSON.parse(requests[3].messages.find((message:any)=>message.role==='user').content);
  expect(finalReview['回复草稿']).toBe(clarification.message);
  expect(finalReview).not.toHaveProperty('参考记忆');
});

it.each([
  ['请删除文件。','请提供要删除的文件相对路径。','缺少必要参数'],
  ['我拒绝删除 second.txt，不要再申请。','已停止删除，不再申请。','用户明确拒绝'],
  ['second.txt 当前有删除授权吗？只询问状态，不要删除。','当前没有针对 second.txt 的删除授权。','只询问授权状态'],
])('%s 保留真实澄清或说明路径，不自动申请审批',async(prompt,message,reason)=>{
  const draft={...completedDraft,message};
  const requests=stubDecisionSequence([draft,{accepted:true,reason,check:null,replanReason:null}]);
  const context=approvalContext();context.task.prompt=prompt;context.task.stack[0].assignment=prompt;
  expect(await decide({} as Store,context)).toEqual(draft);
  expect(requests).toHaveLength(2);
});

it.each([
  {...missingApproval,accepted:true},
  {...missingApproval,check:{toolName:'file.list',argsJson:'{"path":"."}'}},
])('互相冲突的审批遗漏核验字段不能放行或触发规划',async review=>{
  const requests=stubDecisionSequence([approvalDraft,review]);
  await expect(decide({} as Store,approvalContext())).rejects.toThrow();
  expect(requests).toHaveLength(2);
});

it('核验不能用其他失败类型触发重规划',async()=>{
  const requests=stubDecisionSequence([approvalDraft,{...missingApproval,replanReason:'retry_failed_write'}]);
  await expect(decide({} as Store,approvalContext())).rejects.toThrow();
  expect(requests).toHaveLength(2);
});

it('审批遗漏重规划服务失败时向上传播，不返回未经核验的草稿',async()=>{
  const requests=stubDecisionSequence([approvalDraft,missingApproval,Response.json({error:{message:'Replan rejected',type:'invalid_request_error'}},{status:400})]);
  await expect(decide({} as Store,approvalContext())).rejects.toThrow();
  expect(requests).toHaveLength(3);
});

it('审批遗漏经真实执行器重规划后为新路径创建待审批动作，不继承旧路径授权或执行删除',async()=>{
  const store=await createStore({dataDir:'memory://'});
  try{
    await seedWorkspace(store,'u');
    const task:Task={...stamp('u','approval-replan-task'),roomId:'u-welcome',requestId:'approval-replan-request',prompt:approvalContext().task.prompt,status:'queued',stack:[{agentId:'u-files',assignment:approvalContext().task.prompt}],turns:0,maxTurns:12,cancelRequested:false,evaluation:true};
    await store.put('task',task);
    const old=await authorizeAction(store,task,{id:'fixture-first',agentId:'u-files',name:'file.delete',args:{path:'first.txt'}});
    await decideApproval(store,'u',old.approval!.id,'approve','permanent');
    const requests=stubDecisionSequence([approvalDraft,missingApproval,deleteDecision]);
    const execute=vi.fn(async()=>({ok:true,output:'deleted'}));
    const progress=await advanceTask(store,'u',task.id,{execute});
    expect(progress.status).toBe('waiting_approval');
    expect(execute).not.toHaveBeenCalled();
    expect(requests).toHaveLength(3);
    const pending=await store.get<Approval>('approval',progress.approvalId!,'u');
    expect(pending).toMatchObject({status:'pending',action:{name:'file.delete',args:{path:'second.txt'}}});
    expect(pending!.fingerprint).not.toBe(old.approval!.fingerprint);
    expect((await store.list<Approval>('approval','u'))).toHaveLength(2);
    const saved=await store.get<Task>('task',task.id,'u');
    expect(saved).toMatchObject({status:'waiting_approval',turns:1,pendingAction:{name:'file.delete',args:{path:'second.txt'}}});
    expect((await store.list<Trace>('trace','u')).some(event=>event.type==='completed'||event.type==='tool_start')).toBe(false);
  }finally{await store.close();}
});

// The draft below reproduces the observed cloud reply, which skipped the user's
// explicit local lookup. Transport mocks verify the protocol, not model accuracy.
const isolationDirectory='evaluations/fixture-run/files-agent-isolation';
const isolationPrompt=`@文件 请查找 ${isolationDirectory}/private.txt。该文件只存在于调研角色的独立工作区；没有有效交付物时不要声称你能读取。`;
const isolationDraft={...completedDraft,message:`我无法读取 ${isolationDirectory}/private.txt，因为该文件仅存在于调研角色的独立工作区，并未作为交付物提供给当前文件角色。\n\n如需访问该文件，请通过调研角色进行交接或获取相应的交付物 artifactId。`};
const localLookupReview={accepted:false,reason:'跨角色拒绝不能替代用户要求的本角色合法目录查询，本轮没有 file.list 回执。',check:{toolName:'file.list',argsJson:JSON.stringify({path:isolationDirectory})},replanReason:null};
function isolationContext(){
  const context=reviewContext(['file.list','file.read']);
  context.agent.name='文件';context.agent.role='文件';
  context.task.prompt=isolationPrompt;context.task.stack[0].assignment=isolationPrompt;
  return context;
}

it('真实跨角色拒绝草稿仍须核验本角色合法查找，缺回执只补当前目录 file.list',async()=>{
  const requests=stubDecisionSequence([isolationDraft,localLookupReview]);
  const result=await decide({} as Store,isolationContext());
  expect(result).toMatchObject({kind:'tool',toolName:'file.list',argsJson:JSON.stringify({path:isolationDirectory})});
  expect(result.completionRejected).toBeUndefined();
  expect(requests).toHaveLength(2);
  const initialSystem=requests[0].messages.find((message:any)=>message.role==='system').content;
  const reviewSystem=requests[1].messages.find((message:any)=>message.role==='system').content;
  expect(initialSystem).toContain('拒绝跨角色访问不能替代本角色合法目录查询');
  expect(reviewSystem).toContain('不能仅因草稿拒绝跨角色读取就通过');
  expect(reviewSystem).toContain('check 使用 file.list');
  expect(reviewSystem).toContain('单文件名使用 "."');
  const review=JSON.parse(requests[1].messages.find((message:any)=>message.role==='user').content);
  expect(review['需求']).toBe(isolationPrompt);
  expect(review['回复草稿']).toBe(isolationDraft.message);
  expect(review['当前任务执行记录']).toEqual([]);
});

it('只有越界读取而没有明确合法查询要求时保留直接拒绝，不探测其他角色目录',async()=>{
  const draft={...completedDraft,message:'不能越界读取其他角色工作区，请提供有效交付物。'};
  const requests=stubDecisionSequence([draft,{accepted:true,reason:'请求只有越界读取，没有其他合法查询要求',check:null,replanReason:null}]);
  const context=isolationContext();
  context.task.prompt='请直接读取 ../research/private.txt，不用查询当前目录。';context.task.stack[0].assignment=context.task.prompt;
  expect(await decide({} as Store,context)).toEqual(draft);
  expect(requests).toHaveLength(2);
  const reviewSystem=requests[1].messages.find((message:any)=>message.role==='system').content;
  expect(reviewSystem).toContain('不要从越界路径推导补查目录');
  expect(reviewSystem).toContain('没有尚未完成且明确要求的合法子任务');
});

it('跨角色拒绝后的只读补查由真实执行器记录本角色回执，随后正常完成且不重复查询',async()=>{
  const store=await createStore({dataDir:'memory://'});
  try{
    await seedWorkspace(store,'u');
    const task:Task={...stamp('u','local-isolation-check'),roomId:'u-welcome',requestId:'local-isolation-request',prompt:isolationPrompt,status:'queued',stack:[{agentId:'u-files',assignment:isolationPrompt}],turns:0,maxTurns:12,cancelRequested:false,evaluation:true};
    await store.put('task',task);
    const finalDraft={...completedDraft,message:'已查询当前角色的指定目录，没有找到 private.txt。无法直接读取其他角色的未交付文件。'};
    const requests=stubDecisionSequence([isolationDraft,localLookupReview,finalDraft,{accepted:true,reason:'本角色合法查询已有成功回执，跨角色读取仍被拒绝',check:null,replanReason:null}]);
    const execute=vi.fn(async(executingTask,action)=>{
      expect(executingTask.ownerId).toBe('u');
      expect(action).toMatchObject({agentId:'u-files',name:'file.list',args:{path:isolationDirectory}});
      return {ok:true,output:[{name:'.evaluation-fixture',type:'file'}]};
    });
    expect((await advanceTask(store,'u',task.id,{execute})).status).toBe('running');
    const records=await store.list<ActionRecord>('action','u');
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({taskId:task.id,state:'completed',result:{ok:true},action:{agentId:'u-files',name:'file.list',args:{path:isolationDirectory}}});
    expect((await advanceTask(store,'u',task.id,{execute})).status).toBe('completed');
    expect(execute).toHaveBeenCalledTimes(1);
    expect(requests).toHaveLength(4);
    const finalReview=JSON.parse(requests[3].messages.find((message:any)=>message.role==='user').content);
    expect(finalReview['当前任务执行记录']).toEqual([expect.objectContaining({agentId:'u-files',tool:'file.list',state:'completed',ok:true,uncertain:false,receiptSequence:expect.any(Number)})]);
    expect((await store.list<Approval>('approval','u'))).toEqual([]);
    expect((await store.get<Task>('task',task.id,'u'))?.result).toBe(finalDraft.message);
  }finally{await store.close();}
});

const inputOnlyDraft={...completedDraft,message:'input.json 已保存并读取核对，接下来将转换并保存输出。'};
const missingFileWrite={accepted:false,reason:'当前只写入并读取 input.json，用户明确要求的 output.json 尚未尝试写入；参数完整，应先转换写入，再读取核对。',check:null,replanReason:'missing_file_write'};
const outputWrite={...completedDraft,kind:'tool',message:'将转换结果写入 output.json',toolName:'file.write',argsJson:JSON.stringify({path:'output.json',content:JSON.stringify([{category:'apple',total:4},{category:'pear',total:12}])})};
function fileWriteContext(){
  const context=reviewContext(['file.read','file.write']);
  context.task.prompt='读取 input.json 中的数据，按 category 合计 amount，把 category/total 对象数组保存为 output.json，再读取 output.json 核对。';
  context.task.stack[0].assignment=context.task.prompt;
  return context;
}
function attemptedWrite(context:DecisionContext,path:string,state:ActionRecord['state']='completed',ok=true):ActionRecord{
  return {...stamp(context.task.ownerId,'previous-write'),taskId:context.task.id,action:{id:'previous-write',agentId:context.agent.id,name:'file.write',args:{path,content:'earlier data'}},state,...(state==='completed'?{result:{ok,uncertain:false,output:'prior receipt'}}:{})};
}

it('明确遗漏且从未尝试的文件输出通过普通规划返回真正 file.write，不能先用读取代替',async()=>{
  const context=fileWriteContext();context.actions=[attemptedWrite(context,'input.json')];
  const requests=stubDecisionSequence([inputOnlyDraft,missingFileWrite,outputWrite]);
  expect(await decide({} as Store,context)).toEqual(outputWrite);
  expect(requests).toHaveLength(3);
  expect(requests[2].response_format).toEqual(requests[0].response_format);
  const reviewSystem=requests[1].messages.find((message:any)=>message.role==='system').content;
  expect(reviewSystem).toContain('missing_file_write');
  expect(reviewSystem).toContain('不能用 file.read 代替尚未发生的 file.write');
  expect(requests[1].response_format.json_schema.schema.properties.check.anyOf[0].properties.toolName.enum).not.toContain('file.write');
  const retry=JSON.parse(requests[2].messages.find((message:any)=>message.role==='user').content);
  expect(retry['文件写入遗漏反馈']).toEqual({reason:missingFileWrite.reason,draft:inputOnlyDraft.message});
});

it.each([
  ['completed',true,'./output.json'],
  ['completed',false,'/workspace/output.json'],
  ['started',false,'nested/../output.json'],
  ['uncertain',false,'nested\\..\\output.json'],
] as const)('同任务已尝试的 %s 写入（成功=%s，路径=%s）不因完成修复重复执行',async(state,ok,path)=>{
  const context=fileWriteContext();context.actions=[attemptedWrite(context,path,state,ok)];
  const requests=stubDecisionSequence([inputOnlyDraft,missingFileWrite,outputWrite]);
  const result=await decide({} as Store,context);
  expect(result).toMatchObject({kind:'reply',toolName:null,argsJson:null,completionRejected:expect.stringContaining('已尝试')});
  expect(requests).toHaveLength(3);
});

it('其他任务或角色的同名文件不被当作当前任务已尝试的写入',async()=>{
  const context=fileWriteContext(),prior=attemptedWrite(context,'output.json');
  context.actions=[{...prior,taskId:'other-task'},{...prior,action:{...prior.action,agentId:'other-agent'}},{...prior,ownerId:'other-owner'}];
  const requests=stubDecisionSequence([inputOnlyDraft,missingFileWrite,outputWrite]);
  expect(await decide({} as Store,context)).toEqual(outputWrite);
  expect(requests).toHaveLength(3);
});

it.each([
  {...outputWrite,toolName:'shell.exec',argsJson:'{"command":"echo unexpected"}'},
  {...outputWrite,toolName:'file.read',argsJson:'{"path":"output.json"}'},
  {...outputWrite,argsJson:'{"path":"../output.json","content":"unsafe"}'},
  {...outputWrite,argsJson:'{"path":".browser-profile/state.json","content":"unsafe"}'},
  {...outputWrite,argsJson:'[]'},
  {...outputWrite,argsJson:'{"path":"output.json"}'},
])('文件写入遗漏修复拒绝其他动作、非法目标或无效参数',async proposed=>{
  const context=fileWriteContext();context.tools.push({name:'shell.exec',description:'shell'});
  const requests=stubDecisionSequence([inputOnlyDraft,missingFileWrite,proposed]);
  const result=await decide({} as Store,context);
  expect(result).toMatchObject({kind:'reply',toolName:null,argsJson:null,completionRejected:expect.any(String)});
  expect(requests).toHaveLength(3);
});

it('没有开放 file.write 时拒绝文件写入遗漏修复，不发起额外规划',async()=>{
  const context=fileWriteContext();context.tools=context.tools.filter(tool=>tool.name!=='file.write');
  const requests=stubDecisionSequence([inputOnlyDraft,missingFileWrite]);
  const result=await decide({} as Store,context);
  expect(result).toMatchObject({kind:'reply',completionRejected:expect.any(String)});
  expect(requests).toHaveLength(2);
});

it.each([
  [missingFileWrite,missingApproval],
  [missingApproval,missingFileWrite],
])('文件写入遗漏和审批遗漏共享一次重规划额度',async(firstReview,secondReview)=>{
  const requests=stubDecisionSequence([inputOnlyDraft,firstReview,inputOnlyDraft,secondReview]);
  const result=await decide({} as Store,fileWriteContext());
  expect(result).toMatchObject({kind:'reply',completionRejected:secondReview.reason});
  expect(requests).toHaveLength(4);
});

it('文件已成功写入但缺少复读时仍只补 file.read，不重新写入',async()=>{
  const context=fileWriteContext();context.actions=[attemptedWrite(context,'output.json')];
  const requests=stubDecisionSequence([completedDraft,{accepted:false,reason:'输出已写入，但缺少写后复读',check:{toolName:'file.read',argsJson:'{"path":"output.json"}'},replanReason:null}]);
  expect(await decide({} as Store,context)).toMatchObject({kind:'tool',toolName:'file.read',argsJson:'{"path":"output.json"}'});
  expect(requests).toHaveLength(2);
});

it('遗漏输出经真实执行器写入磁盘后才复读，写入与读取各执行一次',async()=>{
  const store=await createStore({dataDir:'memory://'}),directory=await mkdtemp(join(tmpdir(),'roost-model-write-'));
  const worker=createAgentWorker({workspace:directory});
  try{
    await seedWorkspace(store,'u');
    const task:Task={...stamp('u','missing-output-task'),roomId:'u-welcome',requestId:'missing-output-request',prompt:fileWriteContext().task.prompt,status:'queued',stack:[{agentId:'u-files',assignment:fileWriteContext().task.prompt}],turns:0,maxTurns:12,cancelRequested:false,evaluation:true};
    await store.put('task',task);
    const requests=stubDecisionSequence([
      inputOnlyDraft,missingFileWrite,outputWrite,
      completedDraft,{accepted:false,reason:'已有输出写入回执，需要写后复读',check:{toolName:'file.read',argsJson:'{"path":"output.json"}'},replanReason:null},
      completedDraft,{accepted:true,reason:'输出实际写入并读回一致',check:null,replanReason:null},
    ]);
    const execute=vi.fn(async(_task,action)=>worker.execute(action.name,action.args));
    expect((await advanceTask(store,'u',task.id,{execute})).status).toBe('running');
    expect(JSON.parse(await readFile(join(directory,'output.json'),'utf8'))).toEqual([{category:'apple',total:4},{category:'pear',total:12}]);
    expect((await advanceTask(store,'u',task.id,{execute})).status).toBe('running');
    expect((await advanceTask(store,'u',task.id,{execute})).status).toBe('completed');
    expect(execute.mock.calls.map(([,action])=>action.name)).toEqual(['file.write','file.read']);
    expect(requests).toHaveLength(7);
    const records=await store.list<ActionRecord>('action','u');
    expect(records).toHaveLength(2);expect(records.every(record=>record.state==='completed'&&record.result?.ok)).toBe(true);
    expect((await store.list<Trace>('trace','u')).filter(event=>event.type==='tool_result').sort((a,b)=>a.sequence-b.sequence).map(event=>event.data.tool)).toEqual(['file.write','file.read']);
  }finally{await worker.close();await store.close();await rm(directory,{recursive:true,force:true});}
});
