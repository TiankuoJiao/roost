import http from 'node:http';
import net from 'node:net';
import { publicUrl, publicLookup } from './network.mjs';

// Agent networks are internal-only. This proxy is their sole routed egress.
// DNS is resolved once, validated, and the chosen address is passed to the
// socket so redirects or DNS rebinding cannot target the host/metadata service.
export function createEgressProxy(){
  const server=http.createServer(async(req,res)=>{
    try{
      const url=publicUrl(req.url||'',{allowHttp:true});
      if(url.protocol!=='http:'||(url.port&&url.port!=='80'))throw new Error('Use HTTPS CONNECT or public HTTP port 80');
      const addresses=await publicLookup(url.hostname),address=addresses[0];
      const headers={...req.headers,host:url.host};for(const key of ['proxy-authorization','proxy-connection','connection','upgrade'])delete headers[key];
      const upstream=http.request(url,{method:req.method,headers,agent:false,autoSelectFamily:false,lookup:(_hostname,_options,callback)=>callback(null,address.address,address.family)},incoming=>{
        let bytes=0;res.writeHead(incoming.statusCode||502,incoming.headers);
        incoming.on('data',chunk=>{bytes+=chunk.length;if(bytes>50_000_000){incoming.destroy();res.destroy();}});incoming.pipe(res);
      });
      upstream.setTimeout(45000,()=>upstream.destroy(new Error('Egress timeout')));
      upstream.on('error',()=>{if(!res.headersSent)res.writeHead(502);res.end('Upstream unavailable');});
      let bytes=0;req.on('data',chunk=>{bytes+=chunk.length;if(bytes>10_000_000){req.destroy();upstream.destroy();}});req.pipe(upstream);
      res.on('close',()=>upstream.destroy());
    }catch{res.writeHead(403);res.end('Destination blocked');}
  });
  server.on('connect',async(req,client,head)=>{
    try{
      const url=publicUrl(`https://${req.url}`);
      if(url.port&&url.port!=='443')throw new Error('Only TLS port 443 is permitted');
      const [address]=await publicLookup(url.hostname);
      const remote=net.connect({host:address.address,port:443,family:address.family});
      remote.setTimeout(60000,()=>remote.destroy());client.setTimeout(60000,()=>client.destroy());
      remote.once('connect',()=>{client.write('HTTP/1.1 200 Connection Established\r\n\r\n');if(head.length)remote.write(head);remote.pipe(client);client.pipe(remote);});
      let bytes=0;const count=chunk=>{bytes+=chunk.length;if(bytes>50_000_000){remote.destroy();client.destroy();}};
      remote.on('data',count);client.on('data',count);remote.on('error',()=>client.destroy());client.on('error',()=>remote.destroy());
      remote.on('close',()=>client.destroy());client.on('close',()=>remote.destroy());
    }catch{client.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n');}
  });
  server.on('upgrade',(_req,socket)=>socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n'));
  return server;
}
