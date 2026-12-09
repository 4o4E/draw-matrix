// 未保存的表单图片是本地 data URL；只有入库后的媒体才有服务器缩略图。
export const thumb=(src:string)=>src.startsWith('/media/')?'/thumb/v1/'+src.slice(7):src
