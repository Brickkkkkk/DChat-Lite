import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { createInterface as questions } from 'node:readline/promises'
import { once } from 'node:events'
import { createMobile } from './server.mjs'
import { args, configuration } from './config.mjs'

const help=`DeepChat 手机联系人 · Node.js 22+
  node mobile/start.mjs --check
  node mobile/start.mjs --setup
  node mobile/start.mjs --tailscale --name Mac
  node mobile/start.mjs --tailscale --name PC --phone-origin https://mac.example.ts.net:17644
  node mobile/start.mjs --url https://your-private-host.example
默认仅监听 127.0.0.1:17644。--tailscale 在私网中临时提供 HTTPS，--url 须已有可信 HTTPS 反向代理。
  --agents codex,dsh,antigravity    仅启用指定客户端，默认启用本机可用的客户端
  --codex /absolute/file            指定程序路径，--dsh 和 --antigravity 同理
  --account codex=个人               多台电脑上同一计费账户可使用相同别名
  --dsh-api-env DEEPSEEK_API_KEY    显式指定本机 API 账户环境变量，默认经 DSH 插件查登录钱包
  --workspace /absolute/project     允许访问的工作目录，默认为独立空目录
  --port 17644                      独立端口
  --phone-origin https://...        允许从此手机首页跨电脑配对，可重复传入`

async function main(){
  const opts=args(process.argv.slice(2))
  if(opts.help){console.log(help);return}
  if(opts.setup){
    const found=configuration({check:true})
    if(!found.agents.length)throw Error('请先安装 Codex、DSH 或 Antigravity 的命令行程序并登录。')
    const cli=questions({input:process.stdin,output:process.stdout})
    const ask=async text=>(await cli.question(text)).trim()
    try{
      console.log('DeepChat · 仅配对自己的手机。电脑和手机需要能通过私网互相访问。')
      opts.name=await ask('电脑名称（回车使用系统名称） ')
      const available=found.agents.map(a=>a.kind).join(',')
      opts.agents=await ask('允许手机使用哪些客户端？回车使用 '+available+'，也可用英文逗号分隔输入子集  ')||available
      const url=await ask('输入这台电脑的私网 HTTPS 根网址，使用 Tailscale 可填 ts，留空仅本机测试  ')
      if(url==='ts')opts.tailscale=true
      else if(url)opts.url=url
      console.log('聊天会使用这些客户端的本机权限与额度，默认在独立工作目录运行。')
    }finally{cli.close()}
  }
  const config=configuration(opts)
  const {agents,missing,url,port,tailscale}=config
  for(const a of agents)console.log(a.kind+' · 已找到 '+a.command)
  if(missing.length)console.log('未找到 '+missing.join('、'))
  if(opts.check){
    console.log('Tailscale · '+(tailscale?'已找到':'未找到')+'。以上仅检测程序，不检查登录和余额。')
    return
  }
  const service=createMobile(config)
  service.http.listen(port,'127.0.0.1')
  await once(service.http,'listening')
  let proxy,terminal,stopping=false
  const quit=()=>{
    if(stopping)return
    stopping=true
    terminal?.close()
    proxy?.kill('SIGINT')
    service.close()
  }
  for(const signal of ['SIGINT','SIGTERM']) process.once(signal,quit)
  if(tailscale){
    proxy=spawn(tailscale,['serve','--https='+port,'http://127.0.0.1:'+port],{shell:false,stdio:['ignore','inherit','inherit']})
    proxy.on('error',()=>{console.error('启动 Tailscale Serve 失败。');quit()})
    proxy.on('exit',()=>{if(!stopping){console.error('私网入口已关闭。');quit()}})
  }
  console.log('工作目录 · '+agents[0].cwd)
  console.log('仅配对你自己的手机。该设备可发任务并查看余额。请勿转发配对码。')
  console.log('打开 '+url+(url.startsWith('http:')?' （仅本机测试，手机请用 --tailscale 或 --url）':''))
  console.log('p 生成配对码，l 列设备，r 设备编号 撤销，q 停止。每条命令回车确认。')
  const issue=()=>console.log('一次性配对码 '+service.issue()+' · 5 分钟内有效，最多尝试 5 次')
  // Do not print pairing secrets to redirected logs or noninteractive services.
  if(!process.stdin.isTTY || !process.stdout.isTTY){
    console.error('请在交互式终端运行以配对新设备。')
    return
  }
  issue()
  terminal=createInterface({input:process.stdin,output:process.stdout})
  terminal.on('close',quit)
  terminal.on('line',line=>{
    const input=line.trim()
    if(input==='p')issue()
    if(input==='q')quit()
    if(input==='l'){
      console.table(service.list().map(p=>({编号:p.id.slice(0,8),首页:p.origin,配对时间:new Date(p.added).toLocaleString(),有效:p.active})))
    }
    if(input.startsWith('r ')){
      const matches=service.list().filter(p=>p.id.slice(0,8)===input.slice(2).trim())
      if(matches.length===1){service.revoke(matches[0].id);console.log('已撤销设备。')}
      else console.log('请输入 l 列出的完整 8 位设备编号。')
    }
  })
}
main().catch(e=>{
  console.error(e.code==='EADDRINUSE'?'端口占用，请检查是否已经启动或指定其他端口。':e.message)
  process.exitCode=1
})
