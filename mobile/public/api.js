// Keys are generated for each computer. Only the non-extractable CryptoKey
// and a compact contact/last balance snapshot go in this browser's IndexedDB.
const message = '无法连接电脑，请检查电脑端服务、私网和手机首页授权。'
let connection
async function store(mode,fn) {
  connection ??= new Promise((resolve,reject)=>{
    const req=indexedDB.open('deepchat-owned-devices',1)
    req.onupgradeneeded=()=>req.result.createObjectStore('phones',{keyPath:'id'})
    req.onerror=()=>reject(new Error('无法使用本机储存，请允许站点数据。'))
    req.onsuccess=()=>resolve(req.result)
  })
  const db=await connection
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('phones',mode)
    let result
    tx.oncomplete=()=>resolve(result)
    tx.onabort=()=>reject(new Error('无法保存手机授权。请检查浏览器储存权限。'))
    const table=tx.objectStore('phones')
    fn(table,x=>{result=x})
  })
}
const read=id=>store('readonly',(table,done)=>{
  const req=table.get(id)
  req.onsuccess=()=>done(req.result)
})
const remove=id=>store('readwrite',table=>table.delete(id))
const encode=value=>btoa(String.fromCharCode(...new Uint8Array(value))).replaceAll('+','-').replaceAll('/','_').replaceAll('=','')
function clean(input) {
  const error=new Error('请输入 HTTPS 根地址。仅本机测试允许 http://127.0.0.1 或 localhost。')
  let url
  try { url=new URL(input) } catch { throw error }
  if(url.pathname!=='/'||url.username||url.password||url.search||url.hash||
    !(url.protocol==='https:'||url.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(url.hostname)))throw error
  return url.origin
}

async function request(url,data,ms=12000) {
  let res,body
  try {
    res=await fetch(url+'/api/mobile',{method:'POST',cache:'no-store',redirect:'error',credentials:'omit',
      headers:{'content-type':'application/json'},body:JSON.stringify(data),signal:AbortSignal.timeout(ms)})
    body=await res.json()
  } catch {throw new Error(message)}
  if(!res.ok)throw new Error(typeof body?.error==='string'?body.error.slice(0,128):message)
  return body
}
function snapshot(host){
  const {id,name,url}=host
  return {id,name,url,agents:host.agents.map(({kind,name,account,balance})=>({kind,name,account,balance,messages:[],busy:false}))}
}
export async function listHosts(){
  return store('readonly',(table,done)=>{
    const r=table.getAll()
    r.onsuccess=()=>done(r.result.map(e=>e.host))
  })
}
export async function pair(input,code){
  if(!globalThis.isSecureContext || !crypto.subtle)throw new Error('请先用受信任的 HTTPS 地址打开手机页面。')
  const url=clean(input)
  if(!/^\d{8}$/.test(code))throw new Error('请输入电脑上显示的 8 位配对码。')
  await listHosts()
  const keys=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify'])
  const key=encode(await crypto.subtle.exportKey('spki',keys.publicKey))
  const {host,phone}=await request(url,{action:'pair',key,code})
  // Do not accept the remote's choice of destination or database index.
  if(!host || host.url!==url || typeof host.id!=='string' || typeof phone!=='string')throw new Error('电脑网址不匹配，请使用电脑显示的完整地址。')
  const id=url+'#'+host.id
  await store('readwrite',table=>{
    const r=table.getAll()
    r.onsuccess=()=>{
      for(const entry of r.result) if(entry.host.url===url)table.delete(entry.id)
      table.put({id,phone,key:keys.privateKey,host:snapshot({...host,id}),server:host.id})
    }
  })
  return {...host,id}
}
async function call(host,action,payload={}) {
  payload.known=Object.fromEntries(host.agents.map(a=>[a.kind,a.revision || '']))
  const device=await read(host.id)
  if(!device)throw new Error('请重新配对。')
  const {phone:id,key,server}=device
  const url=clean(device.host.url)
  const {nonce}=await request(url,{id,action:'challenge'})
  const bytes=new TextEncoder().encode(JSON.stringify(['deepchat-mobile-v1',server,id,location.origin,nonce,action,payload]))
  const signature=encode(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},key,bytes))
  const result=await request(url,{id,action,payload,nonce,signature},action==='balances'?24000:10000)
  if(action==='forget')return result.ok
  if(result.id!==server || result.url!==url)throw new Error('电脑身份变更，请重新配对。')
  const current={...result,id:host.id}
  for(const agent of current.agents){
    if(!agent.messages)agent.messages=host.agents.find(a=>a.kind===agent.kind && a.revision===agent.revision)?.messages || []
  }
  const next=snapshot(current)
  if(JSON.stringify(device.host)!==JSON.stringify(next)){
    await store('readwrite',table=>{
      const r=table.get(device.id)
      r.onsuccess=()=>{if(r.result?.phone===id)table.put({...r.result,host:next})}
    })
  }
  return current
}

export const refresh=(host,{balances=false}={})=>call(host,balances?'balances':'state')
export const send=(host,kind,text)=>call(host,'send',{kind,text,requestId:crypto.randomUUID()})
export const cancel=(host,kind)=>call(host,'cancel',{kind})
export const reset=(host,kind)=>call(host,'reset',{kind})
export async function forget(host){
  let revoked=false
  try { revoked=await call(host,'forget') } catch { /* local removal still works offline */ }
  await remove(host.id)
  return revoked
}
