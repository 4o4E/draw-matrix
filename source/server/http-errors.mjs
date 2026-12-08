import {STATUS_CODES} from 'node:http'

// 只有应用主动提供的 logReason 可写入日志；模板、JSON 解析器或第三方异常可能回显输入。
export const invalid=(message,statusCode=400,logReason=message)=>Object.assign(new Error(message),{statusCode,logReason})
export function errorDetails(error){
  const code=error.cause?.code??error.code
  const site=error.logReason===undefined?error.stack?.match(/^\s+at [^\n]*[\\/]([\w-]+\.mjs:\d+:\d+)\)?$/m)?.[1]:undefined
  return {code:typeof code==='string'&&/^[A-Z0-9_]{1,64}$/.test(code)?code:undefined,site}
}
export function registerHttpErrors(app){
  app.setNotFoundHandler(()=>{throw invalid('请求的资源不存在。',404)})
  app.setErrorHandler((error,req,reply)=>{
    const status=error.statusCode||500
    const message=status===500?'本机服务处理失败，请检查数据目录。':status===413?`请求体超过此接口的 ${req.routeOptions.bodyLimit/1024} KiB 上限。`:error.message
    req.failure={reason:error.logReason??STATUS_CODES[status],...errorDetails(error)}
    reply.code(status).send({error:message,reqId:req.id})
  })
  // 状态码涵盖手动回复、插件及静态资源；每个失败响应只记一次。用路由模板，不记录 URL 和请求数据。
  app.addHook('onSend',async(req,reply,payload)=>{
    if(reply.statusCode>=400){
      reply.header('X-Request-Id',req.id)
      const route=req.routeOptions.url??['/media/','/assets/','/api/'].find(prefix=>req.url.startsWith(prefix))?.concat('*')??'(unmatched)'
      req.log.error({method:req.method,route,statusCode:reply.statusCode,...(req.failure??{reason:STATUS_CODES[reply.statusCode]})},'request.failed')
    }
    return payload
  })
}
