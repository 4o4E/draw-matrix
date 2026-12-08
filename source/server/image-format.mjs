// 浏览器读取前 24 字节来预览，服务端独立识别原始内容；两端都不信任扩展名或 MIME。
export function imageFormat(bytes){
  if(bytes.length<4)return
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),head=view.getUint32(0)
  if(bytes.length>=24 && head===0x89504e47 && view.getUint32(4)===0x0d0a1a0a)return 'png'
  if((head>>>8)===0xffd8ff)return 'jpeg'
  if(bytes.length>=16 && head===0x52494646 && view.getUint32(8)===0x57454250)return 'webp'
  if(bytes.length>=13 && head===0x47494638 && (view.getUint16(4)===0x3761||view.getUint16(4)===0x3961) && view.getUint16(6,true) && view.getUint16(8,true))return 'gif'
}
