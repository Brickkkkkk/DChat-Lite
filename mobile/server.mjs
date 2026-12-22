import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { Problem, requireThat, registry, originOf } from './pairing.mjs'
import { createAgent } from './agents.mjs'
import { readBalance } from './balances.mjs'
import { requestWallet } from './wallet-link.mjs'

const files = new Map(Object.entries({
  '/':'text/html; charset=utf-8','/app.js':'text/javascript','/style.css':'text/css',
  '/api.js':'text/javascript','/sw.js':'text/javascript','/manifest.webmanifest':'application/manifest+json',
  '/logo.png':'image/png','/icon-192.png':'image/png','/icon-512.png':'image/png'
}))
const names = {codex:'Codex', dsh:'DSH', antigravity:'Antigravity'}
const idle = 30 * 60000

async function body(req) {
  requireThat(req.headers['content-type']?.split(';')[0] === 'application/json',415,'需要 JSON 请求。')
  let size=0
  const chunks=[]
  for await (const chunk of req) {
    size+=chunk.length
    requireThat(size<=32768,413,'请求过长。')
    chunks.push(chunk)
  }
  let data
  try { data = JSON.parse(Buffer.concat(chunks).toString()) } catch {}
  requireThat(data && typeof data === 'object' && !Array.isArray(data),400,'无效请求。')
  return data
}

export function createMobile(config, {open=createAgent, balance=readBalance, desktopWallet=requestWallet}={}) {
  const {directory, agents, name} = config
  const url = originOf(config.url)
  // Origin only gates browsers. Even the bundled Android UI needs a
  // one-time pairing code and proof of possession for every action.
  const origins = new Set([url,'https://appassets.androidplatform.net',...(config.origins||[]).map(originOf)])
  const hosts = new Set([new URL(url).host,'127.0.0.1:'+config.port,'localhost:'+config.port])
  const phones = registry({directory,scope:{url,agents}})
  const rooms = new Map()
  const wallets = new Map()
  let refreshing
  let lastRefresh=0
  let closed=false
  function session(id,kind) {
    const key=id+':'+kind
    if(!rooms.has(key)) rooms.set(key,{revision:randomUUID(),messages:[],seen:new Set(),last:Date.now()})
    return rooms.get(key)
  }
  function destroy(room) {
    const {task,client}=room
    room.task=room.client=null
    task?.abort()
    client?.close()
  }
  function revoke(id) {
    phones.revoke(id)
    for(const [key,room] of rooms) if(key.startsWith(id+':')) {
      destroy(room)
      rooms.delete(key)
    }
  }
  const cleaner=setInterval(()=>{
    for(const [key,room] of rooms) if(!room.task && Date.now()-room.last>idle) {
      destroy(room)
      rooms.delete(key)
    }
  },30000)
  cleaner.unref()
  function summary(id,known) {
    return {id:phones.id,url,name,agents:agents.map(agent=>{
      const {kind}=agent
      const room=session(id,kind)
      return {kind, name:names[kind],account:agent.account || '',busy:!!room.task,
        revision:room.revision, messages:known?.[kind]===room.revision ? undefined : room.messages,
        balance:wallets.get(kind) || {source:names[kind],items:[],note:'尚未查询'}}
    })}
  }
  const controller=new AbortController()
  async function refreshBalances() {
    if(refreshing) return refreshing
    if(Date.now()-lastRefresh<30000) return
    lastRefresh=Date.now()
    refreshing=Promise.all(agents.map(async agent=>{
      const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(18000)])
      let result
      try {
        result=await (agent.kind==='dsh' && !agent.apiKeyEnv ?
          desktopWallet(directory,signal) : balance(agent,signal))
      } catch {}
      const previous=wallets.get(agent.kind)
      if(!result?.items?.length && previous?.items.length) {
        wallets.set(agent.kind,{...previous,note:'上次记录 · 刷新未成功'})
      } else wallets.set(agent.kind,{...(result||{source:names[agent.kind],items:[],note:'暂不可用'}),updatedAt:Date.now()})
    })).finally(()=>{refreshing=null})
    return refreshing
  }
  function post(room,role,text) {
    room.revision=randomUUID()
    room.messages.push({role,text,at:Date.now()})
    if(room.messages.length>40) room.messages.splice(0,room.messages.length-40)
    room.last=Date.now()
  }
  function start(room,agent,payload) {
    const {text,requestId}=payload
    requireThat(typeof text==='string' && text.trim() && Array.from(text).length<=2000,400,'消息需为 1 至 2000 字。')
    requireThat(typeof requestId==='string' && /^[a-f0-9-]{36}$/.test(requestId),400,'缺少请求编号。')
    if(room.seen.has(requestId)) return
    requireThat(!room.task,409,'正在回复，请稍候。')
    requireThat([...rooms.values()].filter(r=>r.task).length<5,429,'电脑上运行的任务过多。')
    room.seen.add(requestId)
    if(room.seen.size>128) room.seen.delete(room.seen.values().next().value)
    const task=room.task=new AbortController()
    post(room,'user',text.trim())
    // Phone requests only select a fixed, locally allowed agent. No project
    // path, flags, executable name, model or provider secret comes from HTTP.
    Promise.resolve().then(()=>{
      task.signal.throwIfAborted()
      room.client??=open(agent)
      return room.client.send(text.trim(),task.signal)
    }).then(reply=>{
      if(room.task===task) post(room,'assistant',reply)
    }).catch(()=>{
      if(room.task!==task) return
      room.client?.close()
      room.client=null
      post(room,'error','未收到回复。请检查电脑端的客户端登录、授权和额度，再重试。')
    }).finally(()=>{if(room.task===task)room.task=null})
  }
  async function api(origin,data) {
    if(data.action==='pair') {
      const phone=phones.pair(origin,data)
      return {phone,host:summary(phone)}
    }
    if(data.action==='challenge') return {nonce:phones.challenge(origin,data.id)}
    const id=phones.authorize(origin,data)
    const {action,payload}=data
    if(action==='forget') {revoke(id);return {ok:true}}
    if(action==='balances') {
      await refreshBalances()
      requireThat(!closed && phones.list().some(p=>p.id===id),401,'设备授权已撤销。')
    } else if(action!=='state') {
      const agent=agents.find(a=>a.kind===payload?.kind)
      requireThat(agent,404,'电脑未授权此客户端。')
      const room=session(id,agent.kind)
      if(action==='send')start(room,agent,payload)
      else if(action==='cancel'){
        if(room.task){destroy(room);post(room,'error','已停止等待回复，新消息会开启新会话。')}
      } else if(action==='reset'){
        destroy(room)
        room.revision=randomUUID()
        room.messages=[]
      } else throw new Problem(404,'不支持此操作。')
    }
    return summary(id,payload?.known)
  }
  const http=createServer({requestTimeout:12000,headersTimeout:10000},async(req,res)=>{
    function reply(status,obj) {
      if(res.destroyed) return
      res.writeHead(status,{'content-type':'application/json; charset=utf-8'})
      res.end(JSON.stringify(obj))
    }
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Content-Security-Policy',"default-src 'none'; connect-src 'self' https: http://127.0.0.1:* http://localhost:*; script-src 'self'; style-src 'self'; img-src 'self'; worker-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
    try {
      requireThat(!closed && hosts.has(req.headers.host),403,'请使用电脑端显示的地址。')
      if(req.method==='GET' && files.has(req.url)){
        const file=new URL('./public'+(req.url==='/'?'/index.html':req.url),import.meta.url)
        const bytes=readFileSync(file)
        res.writeHead(200,{'content-type':files.get(req.url)})
        return res.end(bytes)
      }
      const origin=req.headers.origin
      requireThat(req.url==='/api/mobile',404,'路径不存在。')
      requireThat(origins.has(origin),403,'请在目标电脑上授权手机首页的网址。')
      res.setHeader('Access-Control-Allow-Origin',origin)
      res.setHeader('Vary','Origin')
      if(req.method==='OPTIONS'){
        res.setHeader('Access-Control-Allow-Methods','POST')
        res.setHeader('Access-Control-Allow-Headers','content-type')
        res.writeHead(204)
        return res.end()
      }
      requireThat(req.method==='POST',405,'仅支持 POST。')
      const data=await body(req)
      requireThat(!closed,503,'已停止服务。')
      reply(200,await api(origin,data))
    }catch(e){
      if(e instanceof Problem)reply(e.status,{error:e.message})
      else reply(500,{error:'电脑端暂不可用，请检查本机配置。'})
    }
  })
  http.maxConnections=48
  function close(){
    closed=true
    clearInterval(cleaner)
    controller.abort()
    for(const room of rooms.values())destroy(room)
    rooms.clear()
    http.close()
    http.closeAllConnections()
  }
  return {http,close,issue:phones.issue,list:phones.list,revoke}
}
