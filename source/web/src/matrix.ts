export type Asset = { id: string; name?: string; ordinal?:number; refs: string[]; prompt: string; tags?:string[] }
export type Picture = { id: string; src: string; jobId:number|null; videoSrc?:string|null }
export type Pair = { role: Asset; action: Asset }
export type Axis = 'role' | 'action'
export type AssetKind=Axis|'style'
export const axisName = { role: '角色', action: '动作', style:'画风' }
export const pairKey = ({role, action}: Pair) => `${role.id}:${action.id}`
