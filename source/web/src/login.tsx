import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'

export function Login() {
  const [error,setError]=useState(''),[busy,setBusy]=useState(false)
  async function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault()
    if(!window.isSecureContext){setError('请通过 HTTPS 或本机地址登录。');return}
    const token=new FormData(e.currentTarget).get('token')
    setBusy(true);setError('')
    try {
      const r=await fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token})})
      if(!r.ok)throw Error(r.status===429?'尝试次数过多，请稍后再试。':(await r.json()).error)
      location.replace('/')
    }catch(e){setError(e instanceof Error?e.message:'无法登录');setBusy(false)}
  }
  return <main className="login-page"><form onSubmit={submit}><Field><FieldLabel htmlFor="login-token">登录 Token</FieldLabel><Input id="login-token" name="token" type="password" autoCapitalize="none" spellCheck={false} autoComplete="current-password" required/>{error && <FieldError role="alert">{error}</FieldError>}</Field><Button type="submit" disabled={busy}>{busy?'登录中…':'登录'}</Button></form></main>
}
