import { homedir, hostname } from 'node:os'
import { join, isAbsolute, delimiter, resolve } from 'node:path'
import { accessSync, constants, mkdirSync, realpathSync, statSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { parseArgs } from 'node:util'
import { originOf } from './pairing.mjs'

export const directory=join(homedir(),'.deepchat-mobile')
const win=process.platform==='win32'
const extra={
  dsh:['/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh'],
  codex:['/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex'],
  agy:[join(directory,'bin',win?'agy.exe':'agy'),join(homedir(),'.local','bin',win?'agy.exe':'agy')],
  tailscale:['/Applications/Tailscale.app/Contents/MacOS/Tailscale']
}
export function executable(name,override) {
  if(override && !isAbsolute(override))throw Error('客户端程序路径必须为绝对路径。')
  const candidates=override?[override]:[
    ...(process.env.PATH||'').split(delimiter).filter(p=>isAbsolute(p)).map(p=>join(p,win?name+'.exe':name)),
    ...(extra[name]||[])
  ]
  for(const file of candidates){
    if(win && !/\.exe$/i.test(file))continue
    try {
      accessSync(file,constants.X_OK)
      if(statSync(file).isFile())return realpathSync(file)
    }catch{}
  }
  if(override)throw Error('找不到可执行的 '+name+' 程序。')
}

export function args(argv) {
  const string={type:'string'}
  const flag={type:'boolean'}
  return parseArgs({args:argv,options:{
    help:flag,check:flag,setup:flag,agents:string,port:string,name:string,url:string,
    tailscale:flag,'phone-origin':{...string,multiple:true},workspace:string,
    codex:string,dsh:string,antigravity:string,
    account:{...string,multiple:true},'dsh-api-env':string,
  }}).values
}
export function tailnet(bin,port) {
  if(!bin)throw Error('未找到 Tailscale，请在手机和电脑安装并登录同一私网。')
  function run(cmd) {
    try {return JSON.parse(execFileSync(bin,cmd,{timeout:10000,encoding:'utf8',stdio:['ignore','pipe','ignore'],maxBuffer:4*1024*1024}))}
    catch {throw Error('请检查 Tailscale 登录状态以及 Serve 功能是否可用。')}
  }
  const status=run(['status','--json'])
  const dns=status.Self?.DNSName?.replace(/\.$/,'')
  if(status.BackendState!=='Running' || !dns || !/^[a-z0-9.-]+\.ts\.net$/i.test(dns))throw Error('请先连接 Tailscale 并启用 MagicDNS。')
  const serve=run(['serve','status','--json'])
  if(serve?.TCP?.[port] || serve?.Web?.[dns+':'+port] || serve?.AllowFunnel?.[dns+':'+port] ||
     Object.values(serve?.Foreground||{}).some(cfg=>cfg.TCP?.[port]))throw Error('该 Tailscale 端口已在使用。请换一个 --port，原服务未更改。')
  return 'https://'+dns+':'+port
}
export function configuration(opts) {
  const port=Number(opts.port||17644)
  if(!Number.isInteger(port)||port<1024||port>65535||port===17643)throw Error('请选择 1024–65535 的端口，避开私聊端口 17643。')
  if(opts.url && opts.tailscale)throw Error('请在 --url 和 --tailscale 中选择一种。')
  const names={codex:'codex',dsh:'dsh',antigravity:'agy'}
  const selected=[...new Set((opts.agents || Object.keys(names).join(',')).split(','))]
  if(selected.some(k=>!Object.hasOwn(names,k)))throw Error('可选 Agent 为 codex,dsh,antigravity。')
  const accounts=new Map()
  for(const entry of opts.account||[]){
    const [kind,label,...rest]=entry.split('=')
    if(!selected.includes(kind)||!label?.trim()||rest.length||label.length>40)throw Error('--account 格式示例 codex=个人')
    accounts.set(kind,label.trim())
  }
  if(opts['dsh-api-env']&&!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(opts['dsh-api-env']))throw Error('需要环境变量名称，请勿传入密钥本身。')
  const cwd=opts.workspace?resolve(opts.workspace):join(directory,'workspace')
  if(!opts.check){
    if(!opts.workspace)mkdirSync(cwd,{mode:0o700,recursive:true})
    if(!statSync(cwd).isDirectory())throw Error('工作目录不存在。')
  }
  const agents=[],missing=[]
  for(const kind of selected){
    const command=executable(names[kind],opts[kind])
    if(!command){missing.push(names[kind]); continue}
    const agent={kind,command,cwd:opts.check?cwd:realpathSync(cwd),account:accounts.get(kind)}
    if(kind==='dsh' && opts['dsh-api-env'])agent.apiKeyEnv=opts['dsh-api-env']
    agents.push(agent)
  }
  if(opts.check)return {agents,missing,tailscale:executable('tailscale')}
  if(agents.length===0 || (opts.agents && missing.length))throw Error('未找到 '+missing.join(', ')+'，请先安装并登录相应 CLI。')
  const tailscale=opts.tailscale ? executable('tailscale') : null
  const url=opts.tailscale?tailnet(tailscale,port):originOf(opts.url||'http://127.0.0.1:'+port)
  if(new URL(url).protocol==='http:' && new URL(url).port!==String(port))throw Error('本机测试地址端口不一致。')
  const origins=(opts['phone-origin']||[]).map(originOf)
  return {name:(opts.name || hostname().replace(/\.local$/,'')).slice(0,48),
    port, url, directory, agents, missing, origins, tailscale}
}
