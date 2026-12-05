import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { parseEnv } from 'node:util'
import { basename, join } from 'node:path'
import { EventSourceParserStream } from 'eventsource-parser/stream'

export const defaultPrompt='用角色图的角色重绘参考图表情，需要保持参考图的画风和笔触，只使用角色图的外形特征'
export const defaultConcurrency=4
export function readConcurrency(file) {
  const raw=parseEnv(readFileSync(file,'utf8')).NEWAPI_MAX_CONCURRENCY
  if(raw===undefined)return defaultConcurrency
  const value=Number(raw)
  if(!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value<1)throw new Error('NEWAPI_MAX_CONCURRENCY 必须是正整数。')
  return value
}
export function readConfig(file) {
  const values = parseEnv(readFileSync(file, 'utf8'))
  const key = values.NEWAPI_API_KEY?.trim()
  if (!key) throw Object.assign(new Error('请在工作区 .env 填写 NEWAPI_API_KEY，再点击生成。'), {statusCode:503})
  const endpoint=values.NEWAPI_RESPONSES_URL?.trim()
  if(!endpoint || !URL.canParse(endpoint) || new URL(endpoint).protocol!=='https:')throw Object.assign(new Error('请在 .env 配置完整的 HTTPS NEWAPI_RESPONSES_URL。'),{statusCode:503})
  return {endpoint,key, model:values.NEWAPI_IMAGE_MODEL || 'gpt-5.6-sol', toolModel:values.NEWAPI_IMAGE_TOOL_MODEL || 'gpt-image-2'}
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
    await response.body?.cancel()
    const hint={401:'令牌无效',403:'令牌无渠道或模型权限',429:'额度或频率受限',503:'没有可用渠道'}[response.status]
    throw new Error(`New API HTTP ${response.status}${hint ? '：'+hint : ''}`)
  }
  let result, completed=false
  const output = item=>{if (item?.type==='image_generation_call' && item.result) result=item.result}
  if (response.headers.get('content-type')?.includes('text/event-stream')) {
    const stream=response.body.pipeThrough(new TextDecoderStream()).pipeThrough(new EventSourceParserStream())
    for await (const {data} of stream) {
      if (!data || data==='[DONE]') continue
      const event=JSON.parse(data)
      if (['error','response.failed','response.incomplete'].includes(event.type)) throw new Error('New API 报告生成失败或未完成。')
      if (event.type==='response.output_item.done') output(event.item)
      if (event.type==='response.completed') { completed=true; event.response?.output?.forEach(output) }
    }
  } else {
    const data=await response.json(); completed=data.status==='completed'; data.output?.forEach(output)
  }
  if (!completed || !result) throw new Error('New API 未返回完整图片；未自动重试。')
  const bytes=Buffer.from(result,'base64'),format=imageFormat(bytes)
  if (!format) throw new Error('New API 返回的结果不是可识别的图片。')
  return {bytes,format}
}
