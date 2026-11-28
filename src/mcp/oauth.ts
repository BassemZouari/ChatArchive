import { createRemoteJWKSet, customFetch, decodeProtectedHeader, jwtVerify, type JWTVerifyGetKey } from "jose";
import { z } from "zod";
import { lstat, open } from "node:fs/promises";

export const READ_SCOPE="chatarchive:read";
const identitySchema=z.strictObject({
  issuer:z.string().url().max(256), audience:z.string().url().max(512), subject:z.string().min(1).max(256),
  clientId:z.string().min(1).max(256), maxLifetimeSeconds:z.number().int().min(60).max(3600).default(900)
});
export type Identity=z.output<typeof identitySchema>;
export function parseIdentity(value:unknown):Identity {
  const i=identitySchema.parse(value);
  const u=new URL(i.issuer),a=new URL(i.audience);
  if(u.protocol!=="https:"||!u.hostname.endsWith(".eu.auth0.com")||u.pathname!=="/"||u.port||u.username||u.password||u.search||u.hash||u.href!==i.issuer)
    throw new Error("Invalid dedicated EU Auth0 issuer");
  if(a.username||a.password||a.search||a.hash||!(a.protocol==="https:"||a.protocol==="http:"&&a.hostname==="127.0.0.1"&&Number(a.port)>=1024&&a.pathname==="/mcp"))
    throw new Error("Invalid resource audience");
  return i;
}
export async function readSmallJson(filename:string):Promise<unknown> {
  const info=await lstat(filename);
  if(!info.isFile()||info.isSymbolicLink()||info.size>16384)throw new Error("Unsafe configuration");
  const file=await open(filename,"r");
  try {
    const b=Buffer.alloc(16385);const {bytesRead}=await file.read(b,0,b.length,0);
    if(bytesRead>16384)throw new Error("Configuration exceeds limit");
    return JSON.parse(b.subarray(0,bytesRead).toString("utf8"));
  }finally{await file.close();}
}
/** A local grant is checked before dispatch and again before releasing a result.
 * Missing, malformed, or disabled grant is denial. No remote mutation. */
export async function grantEnabled(filename:string):Promise<boolean> {
  try {return z.strictObject({enabled:z.literal(true)}).safeParse(await readSmallJson(filename)).success;}
  catch{return false;}
}
export async function boundedProviderFetch(url:URL,options:RequestInit={}):Promise<Response> {
  const signal=AbortSignal.timeout(5000);
  const response=await fetch(url,{...options,redirect:"error",signal:options.signal?AbortSignal.any([options.signal,signal]):signal});
  if(response.status!==200||!response.body){await response.body?.cancel();throw new Error("Provider unavailable");}
  const reader=response.body.getReader();const chunks:Uint8Array[]=[];let size=0;
  try{
    while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>65536)throw new Error("Provider response exceeds limit");chunks.push(value);}
  }finally{await reader.cancel().catch(()=>{});}
  return new Response(Buffer.concat(chunks),{status:200,headers:{"content-type":"application/json"}});
}
export async function providerKeys(i:Identity):Promise<JWTVerifyGetKey> {
  const meta=await (await boundedProviderFetch(new URL(".well-known/openid-configuration",i.issuer))).json() as Record<string,unknown>;
  if(meta.issuer!==i.issuer||!Array.isArray(meta.code_challenge_methods_supported)||!meta.code_challenge_methods_supported.includes("S256")||
     !Array.isArray(meta.token_endpoint_auth_methods_supported)||!meta.token_endpoint_auth_methods_supported.includes("none")||typeof meta.jwks_uri!=="string")throw new Error("Provider discovery mismatch");
  const jwks=new URL(meta.jwks_uri);
  if(jwks.origin!==new URL(i.issuer).origin||jwks.username||jwks.password||jwks.search||jwks.hash)throw new Error("Untrusted key endpoint");
  return createRemoteJWKSet(jwks,{timeoutDuration:5000,cooldownDuration:15000,cacheMaxAge:300000,
    [customFetch]:async(url,opts)=>{
      if(url!==jwks.href)throw new Error("Untrusted key endpoint");
      const response=await boundedProviderFetch(jwks,opts);
      const obj=await response.json() as {keys?:unknown[]};
      if(!Array.isArray(obj.keys)||obj.keys.length<1||obj.keys.length>16)throw new Error("Invalid JWKS");
      const ids=new Set<string>();
      for(const value of obj.keys){
        const k=z.object({kid:z.string().min(1).max(128),kty:z.string()}).passthrough().parse(value);
        if(ids.has(k.kid)||["d","p","q","dp","dq","qi","oth"].some(n=>n in k))throw new Error("Invalid public key set");
        ids.add(k.kid);
      }
      return new Response(JSON.stringify(obj),{status:200,headers:{"content-type":"application/json"}});
    }
  });
}
export type VerifiedIdentity={expiresAt:number};
export function tokenVerifier(i:Identity,key:JWTVerifyGetKey) {
  return async(token:string):Promise<VerifiedIdentity|null>=>{
    if(!token||token.length>16384)return null;
    try {
      const h=decodeProtectedHeader(token);
      if(h.alg!=="RS256"||h.typ?.toLowerCase()!=="at+jwt"||typeof h.kid!=="string"||h.kid.length<1||h.kid.length>128||
         ["jku","jwk","x5u","crit"].some(n=>n in h))return null;
      const {payload:p}=await jwtVerify(token,key,{algorithms:["RS256"],issuer:i.issuer,audience:i.audience,
        requiredClaims:["iss","aud","sub","exp","iat","jti","client_id","scope"],maxTokenAge:i.maxLifetimeSeconds,clockTolerance:0});
      const now=Math.floor(Date.now()/1000);
      if(p.sub!==i.subject||p.client_id!==i.clientId||typeof p.jti!=="string"||!p.jti||
        typeof p.scope!=="string"||!p.scope.split(" ").includes(READ_SCOPE)||!Number.isSafeInteger(p.exp)||!Number.isSafeInteger(p.iat)||
        p.exp!<=p.iat!||p.exp!-p.iat!>i.maxLifetimeSeconds||p.iat!>now||p.exp!<=now)return null;
      return {expiresAt:p.exp!};
    }catch{return null;}
  };
}
