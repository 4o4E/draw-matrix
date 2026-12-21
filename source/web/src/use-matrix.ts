import { useCallback, useEffect, useState } from 'react'
import type { Asset, Picture } from './matrix'

export type Job = { id:number; roleId:string; actionId:string; status:'queued'|'running'|'cancelling'|'cancelled'|'failed'|'done'; error:string|null; retryAttempt?:number; retryTotal?:number; kind?:'video'; retryable?:boolean; resumable?:boolean }
export const isActive=(j:Job)=>j.status==='running'||j.status==='queued'||j.status==='cancelling'
export type Matrix = { revision:number; roles:Asset[]; actions:Asset[]; styles:Asset[]; pictures:(Picture & {roleId:string;actionId:string})[]; jobs:Job[]; recent:Job[]; concurrency:number; instruction:string; defaultPrompt:string; videoModesEnabled:boolean }

export function useMatrix() {
  const [state,setState]=useState<Matrix|null>(null), [error,setError]=useState('')
  const request=useCallback(async(path='/api/state',method='GET',body?:unknown)=>{
    const res=await fetch(path,{method,cache:'no-store',...(body!==undefined && {headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})})
    if(res.status===401){location.replace('/login');throw Error('请重新登录。')}
    if(!res.ok){const data=await res.json();throw new Error(data.error || `HTTP ${res.status}`)}
    const next:Matrix=await res.json()
    setState(current=>!current || next.revision>current.revision || (next.revision===current.revision && next.videoModesEnabled!==current.videoModesEnabled) ? next : current)
  },[])
  const reload=useCallback(()=>request().then(()=>setError(''),(e:Error)=>setError(e.message)),[request])
  useEffect(()=>{void reload();window.addEventListener('focus',reload);return()=>window.removeEventListener('focus',reload)},[reload])
  const active=state?.jobs.some(isActive)
  useEffect(()=>{
    if(!active)return
    let stopped=false,timer:number
    const poll=async()=>{await reload();if(!stopped)timer=window.setTimeout(poll,1000)}
    timer=window.setTimeout(poll,700);return ()=>{stopped=true;clearTimeout(timer)}
  },[active,reload])
  return {state,request,error,reload}
}
