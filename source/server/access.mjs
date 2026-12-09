import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import cookie from '@fastify/cookie'
import rateLimit from '@fastify/rate-limit'
import {invalid} from './http-errors.mjs'

const week=7*24*60*60
const name='__Host-draw_session', options={path:'/',httpOnly:true,sameSite:'strict',secure:true}
const persistent={...options,maxAge:400*24*60*60}
const digest=text=>createHash('sha256').update(text).digest()

export function protect(app,token) {
  if(typeof token!=='string' || token.trim().length<32)throw Error('请设置至少 32 个字符的独立 LOGIN_TOKEN。')
  const expected=digest(token)
  // 同一 Token 始终对应同一个浏览器凭据，既不保存服务端会话，也不把原始 Token 放进 Cookie。
  const credential=createHmac('sha256',token).update('draw-matrix/browser-access/v1').digest('base64url')
  const credentialDigest=digest(credential)
  app.register(cookie,{hook:false})
  // 除登录页面、前端资源和健康检查以外，所有接口及原图下载都要验证登录凭据。
  app.addHook('onRequest',async(req,reply)=>{
    const route=req.routeOptions.url,path=req.url.split('?',1)[0],host=req.headers.host
    const read=req.method==='GET'||req.method==='HEAD',origin=req.headers.origin
    const loopback=/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host)
    reply.header('X-Content-Type-Options','nosniff').header('Referrer-Policy','no-referrer').header('X-Frame-Options','DENY')
    if(read && route==='/*' && /^\/assets\/[\w.-]+\.(js|css)$/.test(path))return
    reply.header('Cache-Control','private, no-store')
    if(!read && (req.headers['sec-fetch-site']==='cross-site' || (origin && origin!==`https://${host}` && !(loopback && origin===`http://${host}`))))throw invalid('仅支持同源 HTTPS 或本机访问。',403)
    if(route==='/api/health'||route==='/api/login'||route==='/login')return
    const value=app.parseCookie(req.headers.cookie??'')[name]
    if(value && timingSafeEqual(digest(value),credentialDigest)){
      if(req.method==='GET' && path==='/')reply.setCookie(name,credential,persistent)
      return
    }
    if(read && path==='/')return reply.redirect('/login')
    throw invalid('请先登录。',401)
  })
  app.addHook('onSend',(req,reply,payload,done)=>{
    // 文件地址不变，私有缓存按 Cookie 隔离；重启服务不改变缓存键。
    if((req.routeOptions.url==='/media/*'||req.routeOptions.url==='/thumb/v1/:file') && [200,206,304].includes(reply.statusCode)){
      reply.header('Cache-Control',`private, max-age=${week}, immutable`).header('Vary','Cookie')
    }
    done(null,payload)
  })
  app.register(async routes=>{
    await routes.register(rateLimit,{global:false})
    routes.post('/api/login',{bodyLimit:4096,config:{rateLimit:{max:10,timeWindow:'1 minute'}}},async(req,reply)=>{
      if(typeof req.body?.token!=='string'||!timingSafeEqual(digest(req.body.token),expected))throw invalid('登录 Token 不正确。',401)
      return reply.setCookie(name,credential,persistent).code(204).send()
    })
  })
  app.post('/api/logout',async(_req,reply)=>{
    return reply.clearCookie(name,options).header('Clear-Site-Data','"cache"').code(204).send()
  })
  app.get('/login',async(_req,reply)=>reply.sendFile('index.html'))
}
