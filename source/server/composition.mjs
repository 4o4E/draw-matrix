// 浏览器预览和服务端提交共用：只有编号图片是占位符，其他提示词始终是可编辑的文字。
export const videoModes={edit:'编辑原视频',reference:'参考生成',extend:'延长视频',auto:'自动判断'}
const gifRef=src=>src.endsWith('.gif')||src.startsWith('data:image/gif;')
export const defaultActionInstruction=(instruction,refs)=>refs.some(gifRef)?'用角色图的角色重绘参考视频':instruction
export const usesVideo=parts=>parts.some(p=>p.type==='input_image'&&gifRef(p.image_url))
// 同一份参数用于生成预览、任务快照及方舟请求。未指定的字段交给模型，不把默认值伪装成已发送值。
export function videoParameters(mode){
  return {generate_audio:false,...(mode&&{omni_reference_task_type:mode}),
    ...(mode==='edit'||mode==='auto'?{ratio:'adaptive',duration:-1}:mode==='extend'?{ratio:'adaptive'}:{})}
}
const keys=['角色图','动作图','画风图']
const token=(group,i)=>`{{${group}${i+1}}}`
const tags=(asset,group)=>asset.refs.map((_,i)=>token(group,i)).join('')
export function initialTemplate(instruction,role,action,style){
  if(style && /\{\{(?:角色图|动作图|画风图)\d+\}\}/u.test(style.prompt))return style.prompt
  let value=(action.prompt||defaultActionInstruction(instruction,action.refs))+'\n'+(role.prompt?role.prompt+'\n':'')+(action.refs.length?'':'本格未提供参考图，请依据动作文字绘制。\n')+'以下是角色图：'+tags(role,keys[0])
  if(action.refs.length)value+=(action.refs.some(gifRef)?'以下是动作参考：':'以下是参考图：')+tags(action,keys[1])
  if(style)value+='\n画风与笔触以画风参考为准。'+(style.prompt?'\n'+style.prompt:'')+(style.refs.length?'\n以下是画风图：'+tags(style,keys[2]):'')
  return value
}
export function compileTemplate(template,role,action,style){
  if(typeof template!=='string'||!template.trim())throw Error('生成模板不能为空。')
  const assets=[role,action,style],content=[],imageLabels=[]
  let cursor=0
  function text(end){const value=template.slice(cursor,end);if(value.trim())content.push({type:'input_text',text:value})}
  for(const m of template.matchAll(/\{\{([^{}]*?)\}\}/gu)){
    text(m.index)
    const part=/^(角色图|动作图|画风图)([1-9]\d*)$/u.exec(m[1]);if(!part)throw Error(`无效的图片占位符：${m[0]}`)
    const src=assets[keys.indexOf(part[1])]?.refs[Number(part[2])-1];if(!src)throw Error(`找不到${m[1]}，请更改图片编号或移除占位符。`)
    content.push({type:'input_image',image_url:src});imageLabels.push(m[1]);cursor=m.index+m[0].length
  }
  text(template.length)
  return {content,imageLabels}
}
