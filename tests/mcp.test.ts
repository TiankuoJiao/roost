import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { callMcpTool, isPublicAddress, listMcpTools, validateMcpUrl } from '../lib/mcp';
import type { McpConnection } from '../lib/types';

const servers:Server[]=[];
afterEach(async()=>{vi.unstubAllEnvs();for(const server of servers.splice(0))await new Promise<void>(r=>server.close(()=>r()));});
async function fixture() {
  let calls=0;
  const server=createServer(async(req,res)=>{
    if(req.method!=='POST'){res.writeHead(405);res.end();return;}
    const mcp=new McpServer({name:'roost-test-fixture',version:'1.0.0'});
    mcp.registerTool('echo',{description:'Echo supplied text',inputSchema:{text:z.string()},annotations:{readOnlyHint:true}},async({text})=>{calls++;return {content:[{type:'text',text:`Observed: ${text}`}]};});
    const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
    res.on('close',()=>{void transport.close();void mcp.close();});
    try {await mcp.connect(transport);await transport.handleRequest(req,res);}catch{if(!res.headersSent)res.writeHead(500);res.end();}
  });
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));servers.push(server);
  const origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
  vi.stubEnv('ROOST_MCP_DEV_ORIGINS',origin);vi.stubEnv('NODE_ENV','test');
  const connection:McpConnection={id:'fixture',ownerId:'alice',createdAt:'2026-11-11',updatedAt:'2026-11-11',name:'Fixture',url:`${origin}/mcp`,enabled:true,allowedTools:['echo']};
  return {connection,calls:()=>calls};
}
describe('MCP transport and destination policy',()=>{
  it('rejects metadata, loopback, private and encoded IPv6 addresses',()=>{
    for(const address of ['127.0.0.1','10.0.0.1','172.16.1.2','192.168.1.1','169.254.169.254','0.0.0.0','100.100.100.200','::1','::ffff:127.0.0.1','fe80::1','fc00::1'])expect(isPublicAddress(address),address).toBe(false);
    expect(isPublicAddress('93.184.216.34')).toBe(true);expect(isPublicAddress('2606:4700:4700::1111')).toBe(true);
    for(const url of ['http://example.com/mcp','https://user:password@example.com/mcp','https://127.0.0.1/mcp','https://169.254.169.254/'])expect(()=>validateMcpUrl(url)).toThrow();
  });
  it('permits local fixture origins only when explicitly listed outside production',()=>{
    vi.stubEnv('ROOST_MCP_DEV_ORIGINS','http://127.0.0.1:3456');vi.stubEnv('NODE_ENV','test');
    expect(validateMcpUrl('http://127.0.0.1:3456/mcp').origin).toBe('http://127.0.0.1:3456');
    expect(()=>validateMcpUrl('http://127.0.0.1:3457/mcp')).toThrow();
    vi.stubEnv('NODE_ENV','production');expect(()=>validateMcpUrl('http://127.0.0.1:3456/mcp')).toThrow();
  });
  it('performs real SDK initialize, tools/list and tools/call exchanges',async()=>{
    const fixtureServer=await fixture();
    const tools=await listMcpTools(fixtureServer.connection);expect(tools.map(t=>t.name)).toContain('echo');
    const result=await callMcpTool(fixtureServer.connection,'echo',{text:'hello'});
    expect(result.ok).toBe(true);expect(JSON.stringify(result.output)).toContain('Observed: hello');expect(fixtureServer.calls()).toBe(1);
  });
  it('does not execute a tool excluded by the configured allowlist',async()=>{
    const f=await fixture();const result=await callMcpTool({...f.connection,allowedTools:[]},'echo',{text:'no'});
    expect(result.ok).toBe(false);expect(f.calls()).toBe(0);
  });
  it('refuses disabled connections before any network exchange',async()=>{
    const f=await fixture();expect((await callMcpTool({...f.connection,enabled:false},'echo',{text:'no'})).ok).toBe(false);expect(f.calls()).toBe(0);
  });
});
