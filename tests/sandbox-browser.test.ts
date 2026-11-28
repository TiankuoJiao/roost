import { expect, it } from 'vitest';
import { createServer, type RequestListener } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentWorker } from '../sandbox/worker.mjs';

const browserExecutable=()=>process.env.ROOST_TEST_BROWSER||(existsSync('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe')?'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe':undefined);

async function navigationFixture(handler:RequestListener){
  const root=await mkdtemp(join(tmpdir(),'roost-navigation-'));
  const server=createServer(handler);
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
  const worker=createAgentWorker({workspace:root,testOrigins:[origin],browserExecutable:browserExecutable()});
  return {origin,worker,async close(){await worker.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));await rm(root,{recursive:true,force:true});}};
}

it('recovers once from a real DOMContentLoaded timeout, returning only the newly loaded page',async()=>{
  let navigations=0;
  const fixture=await navigationFixture((req,res)=>{
    if(req.url==='/stall.js')return;
    if(req.url!=='/retry'){res.end();return;}
    navigations++;
    res.setHeader('content-type','text/html');
    res.end(`<title>Navigation ${navigations}</title><h1>Result ${navigations}</h1>${navigations===1?'<script defer src="/stall.js"></script>':''}`);
  });
  try{
    const result=await fixture.worker.execute('browser.open',{url:`${fixture.origin}/retry`,timeoutMs:500});
    expect(result.ok,JSON.stringify(result)).toBe(true);
    expect(navigations).toBe(2);
    expect(result.output).toMatchObject({url:`${fixture.origin}/retry`,title:'Navigation 2',text:'Result 2',navigation:{attempts:2,recovered:true}});
  }finally{await fixture.close();}
},35000);

it('bounds failed navigation recovery and never returns a partial document as a successful observation',async()=>{
  let navigations=0;
  const fixture=await navigationFixture((req,res)=>{
    if(req.url==='/stall.js')return;
    if(req.url!=='/timeout'){res.end();return;}
    navigations++;
    res.setHeader('content-type','text/html');
    res.end('<title>Unfinished</title><h1>Partial content</h1><script defer src="/stall.js"></script>');
  });
  try{
    const started=Date.now();
    const result=await fixture.worker.execute('browser.open',{url:`${fixture.origin}/timeout`,timeoutMs:500});
    expect(result.ok).toBe(false);expect(result.uncertain).toBe(false);
    expect(navigations).toBe(2);
    expect(Date.now()-started).toBeLessThan(10000);
    expect(result.output).toMatchObject({requestedUrl:`${fixture.origin}/timeout`,navigation:{attempts:2,recovered:false}});
    expect(result.output).not.toHaveProperty('text');
    expect(result.output).not.toHaveProperty('elements');
  }finally{await fixture.close();}
});

it('does not retry HTTP denial/error responses, including those whose loading times out',async()=>{
  const requests:Record<string,number>={};
  const fixture=await navigationFixture((req,res)=>{
    if(req.url==='/stall.js')return;
    const route=req.url||'/';requests[route]=(requests[route]||0)+1;
    const status=Number(route.slice(1));res.statusCode=status;
    res.setHeader('content-type','text/html');
    res.end(`<title>Unavailable</title><h1>HTTP ${status}</h1>${status===503?'<script defer src="/stall.js"></script>':''}`);
  });
  try{
    for(const status of [403,429,503]){
      const result=await fixture.worker.execute('browser.open',{url:`${fixture.origin}/${status}`,timeoutMs:500});
      expect(result.ok,JSON.stringify(result)).toBe(false);
      expect(requests[`/${status}`]).toBe(1);
      expect(result.output).toMatchObject({navigation:{attempts:1,recovered:false,httpStatus:status}});
    }
  }finally{await fixture.close();}
});

it('uses a real browser for observation, stale-safe input, click and screenshot',async()=>{
  const root=await mkdtemp(join(tmpdir(),'roost-browser-'));
  const server=createServer((_req,res)=>{res.setHeader('content-type','text/html; charset=utf-8');res.end('<!doctype html><title>Roost fixture</title><label>Report<input placeholder="Report title" id="title"></label><input type="password" placeholder="Secret"><button onclick="document.querySelector(\'h1\').textContent=document.querySelector(\'#title\').value">Save report</button><h1>No report yet</h1>');});
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
  const origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
  const edge='C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  const worker=createAgentWorker({workspace:root,testOrigins:[origin],browserExecutable:process.env.ROOST_TEST_BROWSER||(existsSync(edge)?edge:undefined)});
  try{
    const opened=await worker.execute('browser.open',{url:origin});expect(opened.ok,JSON.stringify(opened)).toBe(true);
    const view=opened.output as {elements:{elementId:string;label:string;type:string}[]};
    expect(view.elements.some(e=>e.type==='password')).toBe(false);
    const field=view.elements.find(e=>e.label==='Report title')!;expect(field).toBeTruthy();
    const typed=await worker.execute('browser.type',{elementId:field.elementId,text:'Saved using actual browser'});expect(typed.ok,JSON.stringify(typed)).toBe(true);
    expect((await worker.execute('browser.type',{elementId:field.elementId,text:'stale'})).ok).toBe(false);
    const button=(typed.output as typeof view).elements.find(e=>e.label==='Save report')!;
    const clicked=await worker.execute('browser.click',{elementId:button.elementId});expect(clicked.ok,JSON.stringify(clicked)).toBe(true);expect(JSON.stringify(clicked.output)).toContain('Saved using actual browser');
    const shot=await worker.execute('browser.screenshot',{path:'artifacts/observed.png'});expect(shot.ok).toBe(true);
    expect((await readFile(join(root,'artifacts','observed.png'))).subarray(1,4).toString()).toBe('PNG');
    const fresh=await worker.execute('browser.snapshot',{});
    const currentField=(fresh.output as typeof view).elements.find(e=>e.label==='Report title')!;
    const concurrent=await Promise.all([
      worker.execute('browser.type',{elementId:currentField.elementId,text:'first room'}),
      worker.execute('browser.type',{elementId:currentField.elementId,text:'second room'}),
    ]);
    expect(concurrent.map(result=>result.ok)).toEqual([true,false]);
    expect((await worker.execute('browser.open',{url:'http://169.254.169.254/latest/meta-data/'})).ok).toBe(false);
  }finally{await worker.close();await new Promise<void>(r=>server.close(()=>r()));await rm(root,{recursive:true,force:true});}
},30000);

it('discovers matching postings beyond the browser text limit and verifies the original detail separately',async()=>{
  const otherJobs=Array.from({length:180},(_,i)=>({title:'Senior design director',location:{name:'Berlin'},absolute_url:'https://jobs.example.com/'+i,metadata:'x'.repeat(220)}));
  const title='Junior Full-Stack Engineer';
  const fixture=await navigationFixture((req,res)=>{
    const detail='http://'+req.headers.host+'/vacancies/123';
    const greenJob={title,location:{name:'London, UK'},absolute_url:detail};
    const leverJob={text:title,categories:{location:'Dublin',allLocations:['Dublin','London, UK']},hostedUrl:detail};
    const ashbyJob={title,location:'Dublin',isListed:true,secondaryLocations:[{location:'London, UK'}],jobUrl:detail};
    if(req.url==='/denied'){res.writeHead(403).end();return;}
    if(req.url==='/html'){res.setHeader('content-type','text/html');res.end('<h1>Welcome</h1>');return;}
    if(req.url==='/vacancies/123'){res.setHeader('content-type','text/html');res.end('<h1>Junior Full-Stack Engineer</h1><button>Apply now</button>');return;}
    res.setHeader('content-type','application/json');
    if(req.url==='/irrelevant'){res.end('{"jobs":[{"status":"ok"}]}');return;}
    res.end(JSON.stringify(req.url==='/lever'?[leverJob]:req.url==='/ashby'?{jobs:[{...ashbyJob,isListed:false},ashbyJob]}:{jobs:[...otherJobs,greenJob]}));
  });
  try{
    const filters={jobKeywords:['junior','graduate'],jobLocations:['London','UK']};
    for(const board of ['greenhouse','lever','ashby']){
      const result=await fixture.worker.execute('browser.open',{url:fixture.origin+'/'+board,...filters});
      expect(result.ok,JSON.stringify(result)).toBe(true);
      expect(result.output).toMatchObject({discoveryOnly:true,matched:1,results:[{title,url:fixture.origin+'/vacancies/123'}],navigation:{httpStatus:200}});
      expect(result.output).not.toHaveProperty('text');
    }
    const verified=await fixture.worker.execute('browser.open',{url:fixture.origin+'/vacancies/123'});
    expect(verified.output).toMatchObject({text:expect.stringContaining('Apply now'),navigation:{httpStatus:200}});
    expect(verified.output).not.toHaveProperty('discoveryOnly');
    const page=await fixture.worker.execute('browser.open',{url:fixture.origin+'/greenhouse',jobKeywords:['senior'],jobOffset:176});
    expect(page.output).toMatchObject({matched:180,nextOffset:null,results:expect.arrayContaining([{title:'Senior design director',location:'Berlin',url:'https://jobs.example.com/176'}])});
    const noMatch=await fixture.worker.execute('browser.open',{url:fixture.origin+'/greenhouse',...filters,jobLocations:['Sidney']});
    expect(noMatch.output).toMatchObject({matched:0,results:[]});
    for(const path of ['html','denied','irrelevant']){
      const result=await fixture.worker.execute('browser.open',{url:fixture.origin+'/'+path,...filters});
      expect(result.ok).toBe(false);
      expect(result.output).not.toHaveProperty('results');
    }
  }finally{await fixture.close();}
},35000);

it('observes delayed job details on the first opening and does not count an empty shell as evidence',async()=>{
  const visits:Record<string,number>={};
  const fixture=await navigationFixture((req,res)=>{
    const route=req.url||'/';
    visits[route]=(visits[route]||0)+1;
    res.setHeader('content-type','text/html');
    res.end('<title>Engineering vacancy</title><main></main>'+(route==='/render'?'<script>setTimeout(()=>document.querySelector("main").innerHTML="<h1>Graduate Engineer</h1><button>Apply</button>",350)</script>':''));
  });
  try{
    const rendered=await fixture.worker.execute('browser.open',{url:fixture.origin+'/render'});
    expect(rendered.ok).toBe(true);
    expect(rendered.output).toMatchObject({text:expect.stringContaining('Graduate Engineer'),elements:expect.arrayContaining([expect.objectContaining({label:'Apply'})])});
    expect(visits['/render']).toBe(1);
    const start=Date.now();
    const blank=await fixture.worker.execute('browser.open',{url:fixture.origin+'/empty'});
    expect(blank.ok).toBe(false);
    expect(blank.output).toMatchObject({title:'Engineering vacancy',text:'',navigation:{attempts:1,httpStatus:200}});
    expect(Date.now()-start).toBeLessThan(5500);
    expect((await fixture.worker.execute('browser.snapshot',{})).ok).toBe(false);
    expect(visits['/empty']).toBe(1);
  }finally{await fixture.close();}
},20000);
