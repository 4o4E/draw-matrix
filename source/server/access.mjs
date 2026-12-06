import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import cookie from '@fastify/cookie'
import rateLimit from '@fastify/rate-limit'

const week=7*24*60*60
const name='__Host-draw_session', options={path:'/',httpOnly:true,sameSite:'strict',secure:true}
const digest=text=>createHash('sha256').update(text).digest()

export function protect(app,token) {
  if(typeof token!=='string' || token.trim().length<32)throw Error('请设置至少 32 个字符的独立 LOGIN_TOKEN。')
  const expected=digest(token),sessions=new Map()
  app.register(cookie,{hook:false})
  // 除登录页面、前端资源和健康检查以外，默认需要会话，包括所有原图和下载。
  app.addHook('onRequest',async(req,reply)=>{
    const route=req.routeOptions.url,path=req.url.split('?',1)[0],host=req.headers.host
    const read=req.method==='GET'||req.method==='HEAD',origin=req.headers.origin
    const loopback=/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host)
    reply.header('X-Content-Type-Options','nosniff').header('Referrer-Policy','no-referrer').header('X-Frame-Options','DENY')
    if(read && route==='/*' && /^\/assets\/[\w.-]+\.(js|css)$/.test(path))return
    reply.header('Cache-Control','private, no-store')
    if(!read && (req.headers['sec-fetch-site']==='cross-site' || (origin && origin!==`https://${host}` && !(loopback && origin===`http://${host}`))))return reply.code(403).send({error:'仅支持同源 HTTPS 或本机访问。'})
    if(route==='/api/health'||route==='/api/login'||route==='/login')return
    const id=app.parseCookie(req.headers.cookie??'')[name]
    if(id && sessions.get(id)>Date.now())return
    if(id)sessions.delete(id)
    if(read && path==='/')return reply.redirect('/login')
    return reply.code(401).send({error:'请先登录。'})
  })
  app.addHook('onSend',(req,reply,payload,done)=>{
    // 每张图有独立且不变的地址；图库增删由实时接口决定，缓存按登录 Cookie 隔离。
    if(req.routeOptions.url==='/media/*' && [200,206,304].includes(reply.statusCode)){
      reply.header('Cache-Control',`private, max-age=${week}, immutable`).header('Vary','Cookie')
    }
    done(null,payload)
  })
  app.register(async routes=>{
    await routes.register(rateLimit,{global:false})
    routes.post('/api/login',{bodyLimit:4096,config:{rateLimit:{max:10,timeWindow:'1 minute'}}},async(req,reply)=>{
      if(typeof req.body?.token!=='string'||!timingSafeEqual(digest(req.body.token),expected))return reply.code(401).send({error:'登录 Token 不正确。'})
      const now=Date.now()
      for(const [id,expires] of sessions)if(expires<=now)sessions.delete(id)
      const id=randomBytes(32).toString('base64url')
      sessions.set(id,now+week*1000)
      return reply.setCookie(name,id,{...options,maxAge:week}).code(204).send()
    })
  })
  app.post('/api/logout',async(req,reply)=>{
    sessions.delete(app.parseCookie(req.headers.cookie??'')[name])
    return reply.clearCookie(name,options).header('Clear-Site-Data','"cache"').code(204).send()
  })
  app.get('/login',async(_req,reply)=>reply.sendFile('index.html'))
}
