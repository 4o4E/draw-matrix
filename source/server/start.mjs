import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { createApp } from './app.mjs'
import { readConcurrency, readConfig } from './newapi.mjs'
import {readVideoConfig,videoProfile} from './seedance.mjs'

const path=relative=>fileURLToPath(new URL(relative,import.meta.url))
const envFile=path('../../.env')
const container=process.argv.includes('--container')
const settings=container ? ()=>process.env : ()=>parseEnv(readFileSync(envFile,'utf8'))
const initial=settings()
const {app,resume}=createApp({directory:path('../../data/'),dist:path('../web/dist/'),getVideoProfile:()=>videoProfile(settings()),config:kind=>(kind==='video'?readVideoConfig:readConfig)(settings()),concurrency:readConcurrency(initial),loginToken:initial.LOGIN_TOKEN})
const host=container?'0.0.0.0':'127.0.0.1'
await app.listen({host,port:4198})
const url=`http://${host}:${app.server.address().port}`
process.once('SIGTERM',()=>void app.close())
process.once('SIGINT',()=>void app.close())
resume(); console.log(`app run at ${url}`)
if(process.argv.includes('--open') && process.platform==='win32')execFile('rundll32.exe',['url.dll,FileProtocolHandler',url],error=>{
  if(error)app.log.error({code:error.code},'browser.open.failed')
})
