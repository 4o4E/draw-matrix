import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { EventSourceParserStream } from 'eventsource-parser/stream'

export const defaultPrompt='用角色图的角色重绘参考图表情，需要保持参考图的画风和笔触，只使用角色图的外形特征'
export const defaultConcurrency=4
export function readConcurrency(values) {
  const raw=values.NEWAPI_MAX_CONCURRENCY
  if(raw===undefined)return defaultConcurrency
  const value=Number(raw)
  if(!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value<1)throw new Error('NEWAPI_MAX_CONCURRENCY 必须是正整数。')
  return value
}
function inputLimit(values,name){
  const raw=values[name]??'1536',value=Number(raw)
  if(!/^\d+$/.test(raw)||!Number.isSafeInteger(value)||value<1)throw Object.assign(new Error(`${name} 必须是正整数（像素）。`),{statusCode:503})
  return value
}
export const readImageBounds=values=>({width:inputLimit(values,'NEWAPI_INPUT_MAX_WIDTH'),height:inputLimit(values,'NEWAPI_INPUT_MAX_HEIGHT')})
export function readConfig(values) {
  const key = values.NEWAPI_API_KEY?.trim()
  if (!key) throw Object.assign(new Error('请配置 NEWAPI_API_KEY，再点击生成。'), {statusCode:503})
  const endpoint=values.NEWAPI_RESPONSES_URL?.trim()
  if(!endpoint || !URL.canParse(endpoint) || new URL(endpoint).protocol!=='https:')throw Object.assign(new Error('请配置完整的 HTTPS NEWAPI_RESPONSES_URL。'),{statusCode:503})
  return {endpoint,key,model:values.NEWAPI_IMAGE_MODEL || 'gpt-5.6-sol',toolModel:values.NEWAPI_IMAGE_TOOL_MODEL || 'gpt-image-2',
    imageBounds:readImageBounds(values)}
}
export function imageFormat(bytes) {
  if (bytes.length>=24 && bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))) return 'png'
  if (bytes.length>=4 && bytes[0]===255 && bytes[1]===216 && bytes[2]===255) return 'jpeg'
  if (bytes.length>=16 && bytes.toString('ascii',0,4)==='RIFF' && bytes.toString('ascii',8,12)==='WEBP') return 'webp'
}

export function requestContent({role,action,instruction=defaultPrompt}) {
  const prompt=action.prompt || instruction
  const content=[{type:'input_text',text:`${prompt}\n${action.refs.length?'':'本格未提供参考图，请依据动作文字绘制。\n'}以下是角色图：`}]
  for(const src of role.refs)content.push({type:'input_image',image_url:src})
  if(action.refs.length){
    content.push({type:'input_text',text:'以下是参考图：'})
    for(const src of action.refs)content.push({type:'input_image',image_url:src})
  }
  return content
}

export async function errorEnvelope(response){
  // 错误响应可能是代理 HTML、大文件或回显的请求。只读取有界内容，不把整段响应写进日志。
  if(!response.body)return {}
  const reader=response.body.getReader(),chunks=[]
  let size=0
  try{
    for(;;){
      const {done,value}=await reader.read();if(done)break
      size+=value.length
      if(size>16384){await reader.cancel();return {}}
      chunks.push(value)
    }
    const text=Buffer.concat(chunks,size).toString('utf8').trim()
    if(text.startsWith('{'))return JSON.parse(text)
    // 纯文本代理页不是可信的错误结构，仅提取已知尺寸错误中的数值。
    const limit=/requires (\d+) patches after processing, exceeding the limit of (\d+)/i.exec(text)
    if(limit)return {message:`Image requires ${limit[1]} patches after processing, exceeding the limit of ${limit[2]}.`}
  }catch{ /* 坏 JSON、超时和断流仍保留已收到的 HTTP 状态及请求 ID。 */ }
  finally{reader.releaseLock()}
  return {}
}

export function gatewayError(response,data,summary,key,parts){
  const error=data?.response?.error??data?.error??data
  const message=typeof error==='string'?error:error?.message??data?.response?.incomplete_details?.reason??data?.incomplete_details?.reason
  const id=response.headers.get('x-oneapi-request-id')||response.headers.get('x-request-id')||data?.request_id||error?.request_id
  const fields=[message,typeof error?.code==='string'&&`code=${error.code}`,typeof error?.param==='string'&&`param=${error.param}`,typeof error?.type==='string'&&error.type!==data.type&&`type=${error.type}`].filter(v=>typeof v==='string'&&v)
  let detail=fields.join(' · ')
  if(key)detail=detail.replaceAll(key,'[已隐藏]')
  for(const part of parts)if(part.type==='input_text')for(const line of part.text.split('\n'))if(line.trim())detail=detail.replaceAll(line,'[输入文字]')
  detail=detail.replace(/data:[^\s"'<>]+/gi,'[图片数据]').replace(/https?:\/\/[^\s"'<>]+/gi,'[URL]')
    .replace(/\bBearer\s+[^\s,;"']+|\bsk-[\w-]+/gi,'[凭据]').replace(/((?:api[_-]?key|token|password|secret)["']?\s*[:=]\s*["']?)[^\s,;"']+/gi,'$1[已隐藏]')
    .replace(/[A-Za-z0-9+/=]{100,}/g,'[长数据]').replace(/[\x00-\x1f\x7f-\x9f\u2028-\u202e]+/g,' ').trim()
  // 请求号单独保留，长错误正文不能挤掉定位所需的关联信息。
  const requestId=typeof id==='string' && /^[\w.:-]{1,128}$/.test(id) && !id.includes(key) && !/^sk-/i.test(id)?id:null
  const hint=/patches.*exceeding the limit/i.test(detail)?'请缩小输入图片的像素尺寸后再生成。':''
  return new Error([summary,detail.slice(0,640),hint,requestId&&`请求 ID：${requestId}`].filter(Boolean).join('；'))
}

export async function generateImage(parts, media, config, request=fetch) {
  const content=[]
  for(const part of parts){
    if(part.type==='input_text'){content.push(part);continue}
    const file=basename(part.image_url),bytes=await readFile(join(media,file))
    content.push({type:'input_image',image_url:`data:image/${file.split('.').pop()};base64,${bytes.toString('base64')}`})
  }
  const response=await request(config.endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(600_000),
    headers:{Authorization:`Bearer ${config.key}`,'Content-Type':'application/json',Accept:'text/event-stream'},
    body:JSON.stringify({model:config.model,store:false,stream:true,input:[{role:'user',content}],
      tools:[{type:'image_generation',model:config.toolModel,output_format:'webp'}],tool_choice:{type:'image_generation'}})})
  if (!response.ok) {
    const data=await errorEnvelope(response)
    const hint={401:'令牌无效',403:'令牌无渠道或模型权限',429:'额度或频率受限',503:'没有可用渠道'}[response.status]
    throw gatewayError(response,data,`New API HTTP ${response.status}${hint?'：'+hint:''}`,config.key,parts)
  }
  let result, completed=false
  const output = item=>{if (item?.type==='image_generation_call' && item.result) result=item.result}
  if (response.headers.get('content-type')?.includes('text/event-stream')) {
    const stream=response.body.pipeThrough(new TextDecoderStream()).pipeThrough(new EventSourceParserStream())
    for await (const {data} of stream) {
      if (!data || data==='[DONE]') continue
      const event=JSON.parse(data)
      if (['error','response.failed','response.incomplete'].includes(event.type)) throw gatewayError(response,event,`New API 生成失败（${event.type}）`,config.key,parts)
      if (event.type==='response.output_item.done') output(event.item)
      if (event.type==='response.completed') { completed=true; event.response?.output?.forEach(output) }
    }
  } else {
    const data=await response.json(); completed=data.status==='completed'
    if(data.error || data.status==='failed' || data.status==='incomplete')throw gatewayError(response,data,'New API 生成失败或未完成',config.key,parts)
    data.output?.forEach(output)
  }
  if (!completed || !result) throw new Error('New API 未返回完整图片；未自动重试。')
  const bytes=Buffer.from(result,'base64'),format=imageFormat(bytes)
  if (!format) throw new Error('New API 返回的结果不是可识别的图片。')
  return {bytes,format}
}
