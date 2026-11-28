import {expect,it} from 'vitest';
import {checkPublicFacts,observedWebPages,publicEvidenceLines,resolveEvidenceQuotes} from '../lib/web-evidence';
import type {Decision,DecisionContext} from '../lib/model';

it('opens a matching merchant link in an observed directory to finish a local recommendation',()=>{
  const directory='https://guide.example/york-bookshops',shop='https://www.minstergatebooks.example/';
  const record=page(directory,'York bookshops','The Minster Gate Bookshop\nAn independent bookshop in York.');
  Object.assign(record.result!.output as object,{elements:[{label:'Visit Website',href:'https://unrelated.example/'},{label:'Visit Website',href:shop}]});
  const ask='帮我找一家约克的独立书店，发我地址和官网。';
  const ctx={...context,tools:[{name:'browser.open',description:'open'}],actions:[record],task:{...context.task,turns:4,prompt:ask,stack:[{agentId:'research',assignment:ask}]}};
  const facts=[{entity:'The Minster Gate Bookshop',field:'address',home:null,sourceUrl:null,quote:null}];
  const result=checkPublicFacts(ctx,observedWebPages(ctx),draft,facts,'open_public',null,null,true,true);
  expect(result?.toolName).toBe('browser.open');
  expect(JSON.parse(result!.argsJson!)).toEqual({url:shop});
});

const prompt='比较两家场馆的普通入场费用、要不要订票和关门时间。';
const context={task:{id:'lookup',ownerId:'me',prompt,stack:[{assignment:prompt}],turns:12,maxTurns:12},agent:{id:'research'},tools:[],actions:[]} as unknown as DecisionContext;
const draft={kind:'reply',message:'普通入场通常无需预约。'} as Decision;
const url='https://guide.example/galleries/city-museum';
const other='https://other.example/visit';
function page(address:string,title:string,text:string,status=200){
  return {ownerId:'me',taskId:'lookup',state:'completed',action:{name:'browser.open',agentId:'research',args:{url:address}},result:{ok:true,output:{url:address,title,text,navigation:{httpStatus:status}}}} as unknown as NonNullable<DecisionContext['actions']>[number];
}
const fact=(field:string,quote:string|null,sourceUrl=url)=>({entity:'城市博物馆（City Museum）',field,home:'https://citymuseum.example',sourceUrl,quote});
function inspect(records:ReturnType<typeof page>[],facts:ReturnType<typeof fact>[]){
  const pages=observedWebPages({...context,actions:records});
  return checkPublicFacts(context,pages,draft,facts,'exact_pages',null,'通常无需预约',true);
}
it('does not turn a free price, a special screening rule, or another venue’s terms into a general booking policy',()=>{
  const price='Free entry, some exhibitions are ticketed.';
  const special='An IMAX film is available separately. Advance booking is recommended.';
  const wrong='General admission is free and you don’t need to book.';
  const records=[page(url,'City Museum',price+'\n'+special),page(other,'Other Gallery',wrong)];
  for(const invalid of [fact('预约',price),fact('预约','Advance booking is recommended.'),fact('预约',wrong,other)]){
    const result=inspect(records,[fact('价格',price),invalid]);
    expect(result?.message).toContain('未确认');expect(result?.message).toContain(price);
    expect(result?.message).not.toContain('无需预约');
  }
  expect(inspect(records,[fact('价格',price)])?.message).toContain('未确认');
});
it('keeps the observed meaning even when the draft or a shorter quote reverses the polarity',()=>{
  const required='Please pre-book free tickets in advance of your visit.';
  const allowed='General admission is free and you don’t need to book.';
  const recommended='We recommend booking your general admission ticket in advance.';
  for(const [body,quote,expected] of [[required,required,'请提前预约'],[allowed,'need to book','无需预约'],[recommended,recommended,'建议预约']]){
    const result=inspect([page(url,'City Museum',body)],[fact('普通入场预约',quote)]);
    expect(result?.message).toContain(expected);
    expect(result?.message).not.toContain('通常无需预约');
  }
});
it('does not treat a quote in a title, a soft 404 page or an HTTP error as an observed fact',()=>{
  for(const record of [page(url,'City Museum – Free entry','Account'),page(url,'404 - City Museum','Free entry.'),page(url,'City Museum','Free entry.',404)]){
    expect(inspect([record],[fact('价格','Free entry')])?.message).not.toContain('Free entry');
  }
});

it('recovers missing fields from an observed institution profile when the user just requests an official link',()=>{
  const body='Free to all\nVisitor information\nOpening times\nMonday - Sunday 10.00-18.00 (last entry 17.15).\nPlease pre-book free tickets in advance of your visit.';
  const record=page(url,'The City Museum',body);
  (record.result!.output as {elements:unknown[]}).elements=[{label:'Visit website',href:'https://citymuseum.example/'}];
  const pages=observedWebPages({...context,actions:[record]});
  const facts=['入场费','是否需要预约','关门时间'].map(field=>fact(field,null));
  const evaluate=(prompt:string,policy:'official_sites'|'open_public'|'exact_pages')=>checkPublicFacts({...context,task:{...context.task,prompt}},pages,draft,facts,policy,null,null,false);
  const result=evaluate('两家普通入场分别要不要钱、要不要订票、几点关门？给我官网链接。','official_sites');
  expect(result?.completionRejected).toBeUndefined();expect(result?.message).toContain('Free to all');
  expect(result?.message).toContain('请提前预约');expect(result?.message).toContain('18.00');expect(result?.message).toContain(url);
  expect(evaluate('只从官网核实，给我官网链接。','open_public')?.message).not.toContain('Free to all');
  expect(evaluate('只核实给定文章。','exact_pages')?.message).not.toContain('请提前预约');
});

it('treats a consent redirect as an access wall even when its translated page returns 200',()=>{
  const map='https://maps.google.co.uk/maps/place/test';
  const consent='https://consent.google.com/m?continue=test';
  const redirected=page(map,'Innan du fortsätter till Google','Välj hur dina uppgifter får användas.');
  (redirected.result!.output as {url:string}).url=consent;
  const pages=observedWebPages({...context,actions:[redirected]});
  expect(pages.blocked).toEqual(new Set([map,consent]));
  expect(pages.documents.size).toBe(0);
  const result=checkPublicFacts(context,pages,draft,[],'open_public',null,null,false);
  expect(result?.completionRejected).toContain('maps.google.co.uk');
  expect(result?.message).not.toContain('当前调研要求的具体事实');
});

it('supports a recommendation from a business’s own page with its name, location and menu, without requiring a review score',()=>{
  const home='https://riverkitchen.example/';
  const ask='找一家剑桥中餐馆';
  const localContext={...context,task:{...context.task,prompt:ask,stack:[{...context.task.stack[0],assignment:ask}]}};
  const records=[page(home,'Home','River Kitchen\nChinese dumplings handmade daily.\n12 Example Road, Cambridge.')];
  const facts=[['菜品','Chinese dumplings handmade daily.'],['地址','12 Example Road, Cambridge.']].map(([field,quote])=>({entity:'河畔餐厅（River Kitchen）',field,home,sourceUrl:home,quote}));
  const pages=observedWebPages({...localContext,actions:records});
  expect(checkPublicFacts(localContext,pages,{...draft,message:'推荐 River Kitchen，它在剑桥，店里每天手做饺子。'},facts,'open_public',null,null,true)).toBeNull();
  const wrong=facts.map(f=>({...f,entity:'Another Restaurant'}));
  expect(checkPublicFacts(localContext,pages,draft,wrong,'open_public',null,null,true)?.completionRejected).toBeTruthy();
});

it('resolves individual location and dish receipts from the actual Cambridge restaurant page',()=>{
  const home='https://chinesecanteen.com/';
  const title='Chinese Canteen · 食府 — Szechuan & Cantonese in Cambridge';
  const address='30 Bridge Street, Cambridge CB2 1UJ';
  const lines=['Chinese Canteen','食府 · CAMBRIDGE','Sichuan fire,','Cantonese poise.','河南烩面','Henan Hand-Pulled Noodle Soup','FIND US','ADDRESS',address];
  const pages=observedWebPages({...context,actions:[page(home,title,lines.join('\n'))]});
  const receipts=publicEvidenceLines(pages);
  const source={entity:'Chinese Canteen（食府）',home,sourceUrl:home};
  const facts=resolveEvidenceQuotes([{...source,field:'地址',quote:'@L9'},{...source,field:'菜单特色',quote:'@L5-L6'}],receipts);
  expect(facts.map(f=>f.quote)).toEqual([address,'河南烩面\nHenan Hand-Pulled Noodle Soup']);
  const ask='@管家 我想找一个好点的剑桥中餐馆，你找一下';
  const req={...context,task:{...context.task,prompt:ask,stack:[{...context.task.stack[0],assignment:ask}]}};
  expect(checkPublicFacts(req,pages,{...draft,message:'推荐食府，店里有河南烩面。'},facts,'open_public',null,null,true)).toBeNull();
  const inflated={...draft,message:'食府的评价很高，推荐河南烩面。'};
  const clean=checkPublicFacts(req,pages,inflated,facts,'open_public',null,null,true);
  expect(clean?.message).toContain('河南烩面');expect(clean?.message).not.toContain('评价很高');expect(clean?.message).toContain(home);
  const ratedAsk='找一家剑桥中餐馆，告诉我顾客评分。';
  const rated={...req,task:{...req.task,prompt:ratedAsk,stack:[{...context.task.stack[0],assignment:ratedAsk}]}};
  expect(checkPublicFacts(rated,pages,inflated,facts,'open_public',null,null,true)?.completionRejected).toContain('评分');
  for(const field of ['电话','address']){
    const wrong={...source,field,quote:'Sichuan fire,'};
    expect(checkPublicFacts(req,pages,draft,[wrong],'open_public',null,null,true)?.completionRejected).toBeTruthy();
  }
  const contactPages=observedWebPages({...req,actions:[page(home,title,'RESERVATIONS & COLLECTION\n01223 312415\nCooked to order')]});
  const phone={...source,field:'联系电话',quote:'01223 312415'};
  expect(checkPublicFacts(req,contactPages,draft,[phone],'open_public',null,null,true)).toBeNull();
  const wrongPhone=checkPublicFacts(req,contactPages,draft,[{...phone,quote:'Cooked to order'}],'open_public',null,'电话：Cooked to order',true);
  expect(wrongPhone?.completionRejected).toBeTruthy();
  expect(wrongPhone?.message).not.toContain('Cooked to order');
  expect(resolveEvidenceQuotes([{...facts[0],sourceUrl:'https://other.example',quote:'@L9'}],receipts)[0].quote).toBeNull();
  expect(resolveEvidenceQuotes([{...facts[0],quote:'@L99'},{...facts[0],quote:'@L6-L5'}],receipts).map(f=>f.quote)).toEqual([null,null]);
});

it('limits reviewer context while keeping the real footer and rejecting spans across omitted material',()=>{
  const line='A verified individual source line, long enough to exercise the excerpt budget.';
  const records=Array.from({length:8},(_,i)=>page('https://venue.example/'+i,'Venue '+i,[...Array(300).fill(line),'FOOTER ADDRESS'].join('\n')));
  const pages=observedWebPages({...context,actions:records});
  const receipts=publicEvidenceLines(pages);
  expect(receipts).toHaveLength(6);
  expect(receipts.flatMap(p=>[p.url,p.title,...p.lines]).join('\n').length).toBeLessThanOrEqual(30000);
  const last=receipts.at(-1)!;
  expect(last.lines.at(-1)).toBe('FOOTER ADDRESS');
  const gap=last.lines.indexOf('[…]');
  expect(gap).toBeGreaterThan(0);
  const fields=[fact('地址','@L'+last.lines.length,last.url),fact('资料','@L'+gap+'-L'+(gap+2),last.url)];
  expect(resolveEvidenceQuotes(fields,receipts).map(f=>f.quote)).toEqual(['FOOTER ADDRESS',null]);
});

it('verifies a brand with and without its company suffix on its own visit page and reads the homepage URL from navigation',()=>{
  const home='https://rookscroft.com/',visit=home+'pages/visit',directory=home+'pages/york-bookshops';
  const address='39 Stonegate, York YO1 8AW';
  const specialty='An independent bookshop run by the author and artist Jayne Siroshton and her family. Home to the Rookscroft book series.';
  const neighbor='An independent bookshop specializing in railway books.';
  const records=[page(home,'Rookscroft','Welcome to Rookscroft\n'+address),page(visit,'Visit – Rookscroft','Come visit us in York, England!\n'+address),page(directory,'York City Centre Bookshops – Rookscroft','The Little Apple Bookshop\n13 High Petergate\nVisit Website\nRookscroft & Company\n1 minute walk from York Minster.\n'+specialty+'\n39 Stonegate\nOxfam Bookshop\n'+neighbor)];
  const pages=observedWebPages({...context,actions:records});
  const ask='帮我找一家约克的独立书店，发我地址和官网。';
  const req={...context,task:{...context.task,prompt:ask,stack:[{...context.task.stack[0],assignment:ask}]}};
  const source={entity:'Rookscroft & Company',home};
  const fields=[{...source,field:'name',sourceUrl:directory,quote:'Rookscroft & Company'},{...source,field:'address',sourceUrl:visit,quote:address},{...source,field:'homepage',sourceUrl:home,quote:null},{...source,field:'独立身份',sourceUrl:directory,quote:specialty}];
  expect(checkPublicFacts(req,pages,draft,fields,'open_public',null,null,true)).toBeNull();
  const wrong=[{...source,field:'address',sourceUrl:directory,quote:'13 High Petergate'},{...source,field:'主页',sourceUrl:home,home:'https://other.example/',quote:null},{...source,field:'主营内容',sourceUrl:directory,quote:neighbor}];
  for(const value of wrong)expect(checkPublicFacts(req,pages,draft,[value],'open_public',null,null,true)?.completionRejected).toBeTruthy();
});

it('groups a grounded recommendation on mobile, retains explicitly requested contact details, and cites each source once',()=>{
  const home='https://chinesecanteen.com/';
  const ask='我想找一个好点的剑桥中餐馆，你找一下';
  const address='30 Bridge Street, CB2 1UJ';
  const long='The menu includes dishes from Sichuan and Cantonese kitchens. Some dishes are cooked to order over an open flame for guests at the restaurant.';
  const details={location:address,open_hours:'11:00 – 22:00',cuisine_features:long,contact:'01223 312415',signature_dishes:'Mapo Tofu',order_online:'On Uber Eats, Deliveroo & HungryPanda'};
  const facts=Object.entries(details).map(([field,quote])=>({entity:'Chinese Canteen 食府（Chinese Canteen）',field,quote,home,sourceUrl:home}));
  const pages=observedWebPages({...context,actions:[page(home,'Chinese Canteen 食府',Object.values(details).join('\n'))]});
  const recommend=(prompt:string)=>checkPublicFacts({...context,task:{...context.task,prompt,stack:[{...context.task.stack[0],assignment:prompt}]}},pages,{...draft,message:'这家餐馆评价很高。'},facts,'open_public',null,null,true)?.message??'';
  const simple=recommend(ask);
  expect(simple.match(/Chinese Canteen/g)).toHaveLength(1);expect(simple.split(home)).toHaveLength(2);
  expect(simple).toContain('地址：'+address);expect(simple).toContain('菜品：Mapo Tofu');
  expect(simple).not.toContain('01223');expect(simple).not.toContain('over an open flame');
  expect(simple).not.toContain('cuisine_features');
  const explicit=recommend(ask+'，给我电话、营业时间和外卖方式。');
  expect(explicit).toContain('电话：01223 312415');expect(explicit).toContain('营业时间：11:00 – 22:00');expect(explicit).toContain(details.order_online);
});

it('keeps a verified dish and location when opening times are incidental, and requires them when explicitly requested',()=>{
  const home='https://venue.example/',name='Chinese Canteen（食府）',title='Chinese Canteen · 食府 — Szechuan & Cantonese in Cambridge';
  const dish='Poached chicken with chilli oil and crushed peanuts.',address='30 Bridge Street, CB2 1UJ';
  const fields=[['店名及菜系','Chinese Canteen'],['菜品特色','食府 · CAMBRIDGE'],['代表菜/特色菜',dish],['地理位置',address],['营业时间','OPEN DAILY']];
  const facts=fields.map(([field,quote])=>({entity:name,home,sourceUrl:home,field,quote}));
  const pages=observedWebPages({...context,actions:[page(home,title,fields.map(([,line])=>line).join('\n'))]});
  const ask='帮我找一个好点的剑桥中餐馆';
  const check=(prompt:string,evidence=facts,sources=pages)=>checkPublicFacts({...context,task:{...context.task,prompt,stack:[{...context.task.stack[0],assignment:prompt}]}},sources,draft,evidence,'open_public',null,null,true,true);
  const answer=check(ask);
  expect(answer?.evidenceComplete).toBe(true);expect(answer?.message).toContain(dish);expect(answer?.message).toContain(address);
  expect(answer?.message).not.toContain('菜品：食府');expect(answer?.message).not.toContain('特色：Chinese Canteen');
  expect(check(ask+'，给我营业时间')?.completionRejected).toContain('营业时间');
  expect(check(ask,facts.filter(f=>f.quote!==dish))?.completionRejected).toBeTruthy();
  expect(check(ask,facts.filter(f=>f.quote!==address))?.message).toContain(address);
  const noAddress=observedWebPages({...context,actions:[page(home,title,dish)]});
  expect(check(ask,facts.filter(f=>f.quote!==address),noAddress)?.completionRejected).toBeTruthy();
});

it('recovers a single street address from an identified shop’s own opened pages without guessing a branch',()=>{
  const home='https://rookscroft.com/',visit=home+'pages/visit',directory=home+'pages/york-bookshops';
  const address='39 Stonegate, York YO1 8AW',description='Independent bookshop run by an author.';
  const dir=page(directory,'York City Centre Bookshops – Rookscroft','Other Books\n42 High Street, York YO1 1AA\n'+address);
  const shop=page(visit,'Visit – Rookscroft',address+'\n'+description);
  const source={entity:'Rookscroft & Company',home};
  const feature={...source,sourceUrl:visit,field:'主营内容',quote:description};
  const query='找一家约克的独立书店。';
  const req={...context,task:{...context.task,prompt:query,stack:[{...context.task.stack[0],assignment:query}]}};
  const check=(records:ReturnType<typeof page>[],quote:string|null,policy:'open_public'|'exact_pages'='open_public')=>{
    const pages=observedWebPages({...req,actions:records});
    return checkPublicFacts(req,pages,draft,[{...source,field:'名称与地址',sourceUrl:directory,quote},feature],policy,null,null,true,true);
  };
  for(const initial of [address,'Rookscroft',null]){
    const result=check([dir,shop],initial);
    expect(result?.evidenceComplete).toBe(true);expect(result?.message).toContain(address);expect(result?.message).toContain(visit);expect(result?.message).not.toContain(directory);
  }
  expect(check([dir,shop],null,'exact_pages')?.completionRejected).toBeTruthy();
  expect(check([dir,shop,page(home,'Rookscroft','Branch 2\n17 King Street, York YO1 9BB')],null)?.completionRejected).toBeTruthy();
  expect(check([dir,shop,page(home,'Rookscroft','Branch 2\n42 Stonegate, York YO1 8AW')],null)?.completionRejected).toBeTruthy();
  expect(check([dir],null)?.completionRejected).toBeTruthy();
});

it('follows the identified merchant’s observed Contact us and About us links when the reviewer omitted or misattributed its website',()=>{
  const home='https://www.minstergatebooks.co.uk/',contact=home+'contact-us/',about=home+'about-us/',guide='https://rookscroft.example/pages/york-bookshops';
  const name='The Minster Gate Bookshop';
  const merchant=page(home,name+' | Antiquarian and secondhand booksellers. Established 1970.',name+'\nAntiquarian and secondhand booksellers. Established 1970.');
  (merchant.result!.output as {elements:unknown[]}).elements=[{label:'About us',href:about},{label:'Contact us',href:contact},{label:'Contact us',href:'https://elsewhere.example/contact'}];
  const competing=page('https://other.example/','Other Bookshop','Other Bookshop');
  (competing.result!.output as {elements:unknown[]}).elements=[{label:'Contact us',href:'https://other.example/contact'}];
  const ask='帮我找一家约克的独立书店，发我地址和官网。';
  const req={...context,task:{...context.task,prompt:ask,stack:[{...context.task.stack[0],assignment:ask}],turns:7,maxTurns:32},tools:[{name:'browser.open',description:'Read a page'}]};
  const lookup=(attempts:ReturnType<typeof page>[],policy:'exact_pages'|'open_public',modelHome:string|null=guide)=>checkPublicFacts(req,observedWebPages({...req,actions:[competing,merchant,...attempts]}),draft,[{entity:name,field:'地址',home:modelHome,quote:null,sourceUrl:guide}],policy,null,null,true,true);
  expect(JSON.parse(lookup([],'open_public')!.argsJson!).url).toBe(contact);
  expect(JSON.parse(lookup([],'open_public',null)!.argsJson!).url).toBe(contact);
  expect(JSON.parse(lookup([page(contact,'Contact us','Contact form')],'open_public')!.argsJson!).url).toBe(about);
  expect(lookup([page(contact,'Contact us','Contact form'),page(about,'About us','About the shop')],'open_public')?.kind).toBe('reply');
  expect(lookup([],'exact_pages')?.kind).toBe('reply');
});

it('recovers requested independence only from the chosen shop’s own directory entry',()=>{
  const home='https://rookscroft.com/',directory=home+'pages/york-bookshops';
  const shop=page(home,'Rookscroft','Rookscroft\n39 Stonegate, York YO1 8AW');
  const ask='找一家约克的独立书店，给我地址和官网。';
  const req={...context,task:{...context.task,prompt:ask,stack:[{...context.task.stack[0],assignment:ask}]}};
  const source={entity:'Rookscroft & Company',home,sourceUrl:home};
  const lookup=(text:string)=>checkPublicFacts(req,observedWebPages({...req,actions:[shop,page(directory,'York City Centre Bookshops – Rookscroft',text)]}),draft,[{...source,field:'地址',quote:'39 Stonegate, York YO1 8AW'},{...source,field:'官网',quote:null}],'open_public',null,null,true,true);
  const detail='An independent bookshop run by the author and artist Jayne Siroshton and her family.';
  const missing='The Little Apple Bookshop\n'+detail+'\nVisit Website\nRookscroft & Company\n1 minute walk from York Minster.\nOxfam Bookshop\n'+detail;
  expect(lookup(missing)?.completionRejected).toBeTruthy();
  const found=lookup('Rookscroft & Company\n1 minute walk from York Minster.\n'+detail+'\n📌 39 Stonegate');
  expect(found?.evidenceComplete).toBe(true);expect(found?.message).toContain(detail);
});
