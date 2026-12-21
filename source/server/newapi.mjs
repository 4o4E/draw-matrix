import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { EventSourceParserStream } from 'eventsource-parser/stream'
import {imageFormat} from './image-format.mjs'
import {invalid} from './http-errors.mjs'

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
  if(!/^\d+$/.test(raw)||!Number.isSafeInteger(value)||value<1)throw invalid(`${name} 必须是正整数（像素）。`,503)
  return value
}
export const readImageBounds=values=>({width:inputLimit(values,'NEWAPI_INPUT_MAX_WIDTH'),height:inputLimit(values,'NEWAPI_INPUT_MAX_HEIGHT')})
export function readConfig(values) {
  const key = values.NEWAPI_API_KEY?.trim()
  if (!key) throw invalid('请配置 NEWAPI_API_KEY，再点击生成。',503)
  const endpoint=values.NEWAPI_RESPONSES_URL?.trim()
  if(!endpoint || !URL.canParse(endpoint) || new URL(endpoint).protocol!=='https:')throw invalid('请配置完整的 HTTPS NEWAPI_RESPONSES_URL。',503)
  return {endpoint,key,model:values.NEWAPI_IMAGE_MODEL || 'gpt-5.6-sol',toolModel:values.NEWAPI_IMAGE_TOOL_MODEL || 'gpt-image-2',
    imageBounds:readImageBounds(values)}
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

function redact(detail,key,parts){
  const hideKey=s=>key?s.replaceAll(key,'[已隐藏]'):s
  detail=hideKey(detail)
  for(const part of parts)if(part.type==='input_text')for(const line of part.text.split('\n'))if(line.trim())detail=detail.replaceAll(hideKey(line),'[输入文字]')
  return detail.replace(/data:[^\s"'<>]+/gi,'[图片数据]').replace(/https?:\/\/[^\s"'<>]+/gi,'[URL]')
    .replace(/\bBearer\s+[^\s,;"']+|\bsk-[\w-]+/gi,'[凭据]').replace(/((?:api[_-]?key|token|password|secret)["']?\s*[:=]\s*["']?)[^\s,;"']+/gi,'$1[已隐藏]')
    .replace(/[A-Za-z0-9+/=]{100,}/g,'[长数据]').replace(/[\x00-\x1f\x7f-\x9f\u2028-\u202e]+/g,' ').trim()
}
export function gatewayError(response,data,summary,key,parts,nonRetryable=false){
  const error=data?.response?.error??data?.error??data
  const message=typeof error==='string'?error:error?.message??data?.response?.incomplete_details?.reason??data?.incomplete_details?.reason
  const ids=[response.headers.get('x-oneapi-request-id'),response.headers.get('x-request-id'),data?.request_id,error?.request_id]
  const fields=[typeof message==='string'&&message.length>8192?'（省略过长的上游错误正文）':message,typeof error?.code==='string'&&`code=${error.code}`,typeof error?.param==='string'&&`param=${error.param}`,typeof error?.type==='string'&&error.type!==data.type&&`type=${error.type}`].filter(v=>typeof v==='string'&&v)
  const detail=redact(fields.join(' · '),key,parts)
  // 请求号单独保留，长错误正文不能挤掉定位所需的关联信息。
  const requestId=ids.find(id=>typeof id==='string'&&/^[\w.:-]{1,128}$/.test(id)&&redact(id,key,parts)===id)
  const overLimit=/patches.*exceeding the limit/i.test(detail)
  const hint=overLimit?'请缩小输入图片的像素尺寸后再生成。':''
  const err=new Error([summary,detail.slice(0,640),hint,requestId&&`请求 ID：${requestId}`].filter(Boolean).join('；'))
  if(nonRetryable||overLimit)err.nonRetryable=true
  return err
}

export async function generateImage(parts, media, config, request=fetch) {
  const content=[]
  for(const part of parts){
    if(part.type==='input_text'){content.push(part);continue}
    const file=basename(part.image_url),bytes=await readFile(join(media,file),{signal:config.signal})
    content.push({type:'input_image',image_url:`data:image/${file.split('.').pop()};base64,${bytes.toString('base64')}`})
  }
  const timeout=AbortSignal.timeout(600_000)
  const response=await request(config.endpoint,{method:'POST',redirect:'error',signal:config.signal?AbortSignal.any([timeout,config.signal]):timeout,
    headers:{Authorization:`Bearer ${config.key}`,'Content-Type':'application/json',Accept:'text/event-stream'},
    body:JSON.stringify({model:config.model,store:false,stream:true,input:[{role:'user',content}],
      tools:[{type:'image_generation',model:config.toolModel,output_format:'webp'}],tool_choice:{type:'image_generation'}})})
  if (!response.ok) {
    const data=await errorEnvelope(response)
    const hint={401:'令牌无效',403:'令牌无渠道或模型权限',429:'额度或频率受限',503:'没有可用渠道'}[response.status]
    throw gatewayError(response,data,`New API HTTP ${response.status}${hint?'：'+hint:''}`,config.key,parts,response.status===401||response.status===403)
  }
  return readImageResponse(response,config.key,parts)
}

async function readImageResponse(response,key,parts){
  const tag=value=>typeof value==='string'&&/^[\w./:+-]{1,128}$/.test(value)?value:undefined
  const mime=tag(response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()),sse=mime==='text/event-stream'
  const types=new Set()
  let result,completed=false,last,eventCount=0,doneMarker=false,status,responseId,requestId,imageStatus,text,refusal,errorData,toolError,problem,shape
  // delta 可能停在凭据或输入文字中间；失败详情只摘录模型已完成的文本，不保存流片段。
  function rememberText(type,value){
    if((type!=='refusal'&&type!=='output_text')||typeof value!=='string'||!value)return
    const excerpt=value.length<=8192?value:`（${value.length} 字符，省略长正文）`
    if(type==='refusal')refusal=excerpt
    else if(type==='output_text')text=excerpt
  }
  function output(item,final){
    const type=tag(item?.type)
    if(type&&types.size<8)types.add(type)
    if(type==='image_generation_call'){
      imageStatus=tag(item.status)??imageStatus
      if(item.error)toolError=item.error
      if(final&&typeof item.result==='string'&&item.result)result=item.result
    }else if(final&&type==='message'&&(!item.role||item.role==='assistant')&&(!item.status||item.status==='completed')&&Array.isArray(item.content)){
      for(const part of item.content)rememberText(part?.type,part?.type==='refusal'?part.refusal:part?.text)
    }
  }
  function envelope(data){
    status=tag(data?.status)??status;responseId=tag(data?.id)??responseId;requestId=tag(data?.request_id)??requestId
    if(data?.error||status==='failed'||status==='incomplete'){problem='生成失败或未完成';errorData=data}
  }
  function failure(why){
    const meta=[`HTTP ${response.status} ${mime??'未知格式'}`,responseId&&`响应 ID：${responseId}`,status&&`status=${status}`,
      sse&&`SSE 事件数=${eventCount}，最后事件=${last??'无'}，[DONE]=${doneMarker?'有':'未读到'}`,shape&&`响应结构=${shape}`,
      `输出类型=${[...types].join(',')||'无'}`,imageStatus&&`图片状态=${imageStatus}`,`图片结果=${result?'已收到':'无'}`].filter(Boolean).join('；')
    const excerpt=refusal??text
    const summary=[`New API ${why}`,redact(meta,key,parts),excerpt&&`${refusal?'拒绝原因':'返回文字'}：${redact(excerpt,key,parts).slice(0,320)}`,'未自动重试。'].filter(Boolean).join('；')
    return gatewayError(response,{...errorData,error:errorData?.error??toolError,request_id:requestId??errorData?.request_id},summary,key,parts)
  }
  try{
    if(!response.body)problem='返回空响应体'
    else if(sse){
      const stream=response.body.pipeThrough(new TextDecoderStream()).pipeThrough(new EventSourceParserStream())
      for await(const packet of stream){
        if(packet.data==='[DONE]'){doneMarker=true;continue}
        if(!packet.data)continue
        eventCount++
        const event=JSON.parse(packet.data)
        last=tag(event?.type)??tag(packet.event)??'未知'
        envelope(event?.response)
        requestId=tag(event?.request_id)??requestId
        if(Array.isArray(event?.response?.output))for(const item of event.response.output)output(item,last==='response.completed')
        if(problem||['error','response.failed','response.incomplete'].includes(last)){problem=`生成失败（${redact(last,key,parts)}）`;errorData=event;break}
        if(last==='response.output_item.added'||last==='response.output_item.done')output(event.item,last==='response.output_item.done')
        if(last==='response.output_text.done')rememberText('output_text',event.text)
        if(last==='response.refusal.done')rememberText('refusal',event.refusal)
        if(last==='response.completed')completed=true
      }
    }else{
      const data=await response.json()
      envelope(data);completed=status==='completed'
      if(!Array.isArray(data?.output)){
        const known=['error','status','data','choices','object','output','message','detail'].filter(k=>Object.hasOwn(data??{},k))
        shape=Array.isArray(data)?'数组':known.join(',')||'无已知 Responses 字段'
      }
      if(Array.isArray(data?.output))for(const item of data.output)output(item,true)
    }
  }catch(e){
    if(e instanceof SyntaxError)throw failure(sse?'SSE 事件数据不是有效 JSON':'响应体不是有效 JSON')
    const code=tag(e.cause?.code??e.code)
    throw failure(e.name==='TimeoutError'?'读取响应超时':`读取响应中断${code?'（'+redact(code,key,parts)+'）':''}`)
  }
  if(problem)throw failure(problem)
  if(!completed)throw failure(`未返回完整图片：${sse?'未收到 response.completed':'响应状态不是 completed'}`)
  if(!result)throw failure('未返回完整图片：响应已完成，但没有图片结果')
  const bytes=Buffer.from(result,'base64'),format=imageFormat(bytes)
  if(!format||format==='gif')throw failure(`返回的结果不是可识别的图片（解码后 ${bytes.length} 字节）`)
  return {bytes,format}
}
