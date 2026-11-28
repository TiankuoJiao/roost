import { isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
export function isPublicAddress(address) {
  const ip=String(address).replace(/^\[|\]$/g,'').toLowerCase();
  if(ip.includes('%'))return false;
  if(isIP(ip)===4){
    const [a,b,c]=ip.split('.').map(Number);
    return !(a===0||a===10||a===127||a>=224||(a===100&&b>=64&&b<=127)||(a===169&&b===254)||(a===172&&b>=16&&b<=31)||(a===192&&(b===168||b===0||b===88&&c===99))||(a===198&&(b===18||b===19||b===51&&c===100))||(a===203&&b===0&&c===113));
  }
  if(isIP(ip)===6){
    const first=parseInt(ip.split(':')[0]||'0',16);
    // Only ordinary global unicast. Reject mapped IPv4, link-local, unique-local,
    // NAT64 and tunnel ranges rather than allowing a path around IPv4 checks.
    return first>=0x2000&&first<=0x3fff&&!ip.startsWith('2001:db8:')&&!ip.startsWith('2001:0:')&&!ip.startsWith('2002:');
  }
  return false;
}
export function isLoopbackHost(host){const h=host.toLowerCase().replace(/^\[|\]$/g,'').replace(/\.$/,'');return h==='localhost'||h==='127.0.0.1'||h==='::1';}
export function publicUrl(input,{allowHttp=false,devOrigins=[]}={}) {
  const url=new URL(input),host=url.hostname.replace(/^\[|\]$/g,'').replace(/\.$/,'').toLowerCase();
  if(url.username||url.password||url.hash)throw new Error('URL credentials and fragments are not allowed');
  if(devOrigins.includes(url.origin)&&isLoopbackHost(host)&&['http:','https:'].includes(url.protocol))return url;
  if(url.protocol!=='https:'&&!(allowHttp&&url.protocol==='http:'))throw new Error('A public HTTPS URL is required');
  if(host==='localhost'||/\.(?:localhost|local|internal|lan)$/.test(host)||isIP(host)&&!isPublicAddress(host))throw new Error('Private and metadata destinations are not allowed');
  if(!host||(!isIP(host)&&!host.includes('.')))throw new Error('A public host name is required');
  return url;
}
export async function publicLookup(host,{allowLoopback=false}={}) {
  const name=host.replace(/^\[|\]$/g,'');
  const entries=await lookup(name,{all:true,verbatim:true});
  if(!entries.length||entries.some(entry=>!(isPublicAddress(entry.address)||allowLoopback&&isLoopbackHost(entry.address))))throw new Error('DNS resolved to a private or metadata destination');
  return entries;
}
