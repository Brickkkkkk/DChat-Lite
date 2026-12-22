// A phone proves possession of its own device key on every request.
// Only public keys are persisted here. Codes and challenges die on restart.
import { createPublicKey, randomBytes, randomInt, randomUUID, verify, createHash } from 'node:crypto'
import { readFileSync, renameSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

export class Problem extends Error {
  constructor(status, message) { super(message); this.status = status }
}
export function requireThat(condition, status, message) {
  if (!condition) throw new Problem(status, message)
}
const invalid = '配对码有误或已失效。请在电脑按 p 并回车获取新码。'
const unauth = '授权已失效。请在电脑确认设备和网址后重新配对。'
export function originOf(input) {
  const url = new URL(input)
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/' ||
      !(url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(url.hostname)))) {
    throw new Error('仅支持 HTTPS 根地址或本机回环测试地址。')
  }
  return url.origin
}

export function registry({directory, scope, now = Date.now}) {
  mkdirSync(directory, {recursive:true, mode:0o700})
  const path = join(directory, 'phones.json')
  const grant = createHash('sha256').update(JSON.stringify(scope)).digest('hex')
  let db
  try {
    db = JSON.parse(readFileSync(path, 'utf8'))
    if (!db.id || !Array.isArray(db.phones) || db.v !== 1) throw Error('手机授权文件损坏，未覆盖。')
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
    db = {v:1, id:randomUUID(), phones:[]}
    save([])
  }
  function save(phones) {
    const file = path + '.' + randomUUID()
    writeFileSync(file, JSON.stringify({...db, phones}), {mode:0o600, flag:'wx'})
    renameSync(file,path)
    db.phones = phones
  }
  let ticket
  const challenges = new Map()
  const find = (id,origin) => db.phones.find(p=>p.id===id && p.origin===origin && p.grant===grant)
  function issue() {
    const code = String(randomInt(100000000)).padStart(8,'0')
    ticket = {code, expires:now()+300000, remaining:5}
    return code
  }
  function pair(origin, {code,key}) {
    requireThat(ticket && ticket.expires > now() && ticket.remaining > 0,403,invalid)
    ticket.remaining--
    requireThat(typeof code === 'string' && code === ticket.code,403,invalid)
    requireThat(db.phones.length < 12,409,'已达到 12 台设备上限，请先撤销旧授权。')
    let pub
    try {
      requireThat(typeof key==='string' && key.length<240,400,'设备公钥无效。')
      pub = createPublicKey({key:Buffer.from(key,'base64url'), type:'spki', format:'der'})
      if (pub.asymmetricKeyType!=='ec' || pub.asymmetricKeyDetails.namedCurve!=='prime256v1') throw Error()
    } catch { throw new Problem(400,'设备公钥无效。') }
    ticket = null
    const phone = {id:randomUUID(), origin, key:pub.export({format:'der',type:'spki'}).toString('base64url'), grant, added:now()}
    save([...db.phones,phone])
    return phone.id
  }
  function challenge(origin, id) {
    requireThat(find(id,origin),401,unauth)
    for (const [nonce,c] of challenges) if(c.until<=now()) challenges.delete(nonce)
    requireThat(challenges.size<256,429,'请求过多，请稍后再试。')
    const nonce = randomBytes(24).toString('base64url')
    challenges.set(nonce, {id,until:now()+45000})
    return nonce
  }
  function authorize(origin, {id,nonce,action,payload,signature}) {
    const phone = find(id,origin)
    const c = challenges.get(nonce)
    requireThat(phone && c && c.id===id && c.until>now() && typeof signature==='string',401,unauth)
    challenges.delete(nonce)
    const bytes = Buffer.from(JSON.stringify(['deepchat-mobile-v1',db.id,id,origin,nonce,action,payload]))
    const ok = verify('sha256',bytes,{
      key:Buffer.from(phone.key,'base64url'),type:'spki',format:'der',dsaEncoding:'ieee-p1363'
    },Buffer.from(signature,'base64url'))
    requireThat(ok,401,unauth)
    return phone.id
  }
  function revoke(id) {
    save(db.phones.filter(p=>p.id!==id))
    for (const [nonce,c] of challenges) if(c.id===id)challenges.delete(nonce)
  }
  return {id:db.id, issue, pair, challenge, authorize, revoke,
    list:()=>db.phones.map(({id,origin,added,grant:g})=>({id,origin,added,active:grant===g}))}
}
