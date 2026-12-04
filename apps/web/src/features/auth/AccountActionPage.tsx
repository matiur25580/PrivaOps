"use client";
import { FormEvent, useEffect, useState } from "react";
import { call } from "../../lib/api-client";
type Kind = "verify" | "forgot" | "reset" | "resend";
export default function AccountActionPage({ kind }: { kind: Kind }) {
  const [token,setToken]=useState(""); const [email,setEmail]=useState(""); const [password,setPassword]=useState("");
  const [busy,setBusy]=useState(false); const [message,setMessage]=useState(""); const [error,setError]=useState("");
  useEffect(()=>{const value=new URLSearchParams(window.location.search).get("token")||"";setToken(value);if(value)window.history.replaceState({},"",window.location.pathname);},[]);
  useEffect(()=>{
    if(kind!=="verify"||!token||busy||message||error)return;
    setBusy(true); void call<{message:string}>("/auth/email/verify",undefined,{method:"POST",body:JSON.stringify({token})})
      .then((result)=>setMessage(result.message)).catch((cause)=>setError(cause instanceof Error?cause.message:"Verification failed."))
      .finally(()=>setBusy(false));
  },[kind,token,busy,message,error]);
  async function submit(event:FormEvent){
    event.preventDefault();setBusy(true);setError("");setMessage("");
    try{
      if(kind==="forgot"||kind==="resend"){
        const path=kind==="forgot"?"/auth/password/forgot":"/auth/email/verification/resend";
        const result=await call<{message:string}>(path,undefined,{method:"POST",body:JSON.stringify({email})});setMessage(result.message);
      }else if(kind==="reset"){
        const result=await call<{message:string}>("/auth/password/reset",undefined,{method:"POST",body:JSON.stringify({token,password})});
        setMessage(result.message);setPassword("");window.history.replaceState({},"",window.location.pathname);
      }
    }catch(cause){setError(cause instanceof Error?cause.message:"The request could not be completed.");}finally{setBusy(false);}
  }
  const title={verify:"Verify your email",forgot:"Reset your password",reset:"Choose a new password",resend:"Resend verification email"}[kind];
  const description={verify:"We are validating your one-time verification link.",forgot:"Enter your account email. If an active account exists, we will send a reset link.",reset:"Choose a new password. The link expires after 30 minutes and can only be used once.",resend:"Enter your email address. If verification is pending, we will send a new link."}[kind];
  return <main className="auth-layout"><section className="auth-intro"><a className="brand" href="/"><span className="brand-mark">P</span>PrivaOps</a><div><p className="eyebrow">ACCOUNT SECURITY</p><h1>Privacy, with <em>proof.</em></h1><p>Secure account recovery and identity verification for your PrivaOps workspace.</p></div><div className="auth-proof"><span>ONE-TIME LINKS</span><span>30-MINUTE EXPIRY</span><span>SECURE SESSIONS</span></div><small>PrivaOps · Privacy operations platform</small></section>
  <section className="auth-panel"><div className="auth-card"><p className="eyebrow">ACCOUNT ACCESS</p><h2>{title}</h2><p className="auth-description">{description}</p>
  {kind==="verify"? <div>{busy&&<p className="alert success" role="status">Verifying your email…</p>}{message&&<p className="alert success" role="status">{message}</p>}{error&&<p className="alert error" role="alert">{error}</p>}{!token&&<p className="alert error" role="alert">This link is missing its verification token.</p>}</div>:
  <form onSubmit={submit}>{(kind==="forgot"||kind==="resend")&&<label>Email address<input type="email" required autoComplete="email" value={email} onChange={e=>setEmail(e.target.value)}/></label>}
  {kind==="reset"&&<><label>New password<input type="password" required minLength={12} maxLength={128} autoComplete="new-password" value={password} onChange={e=>setPassword(e.target.value)}/><small>Use at least 12 characters.</small></label>{!token&&<p className="alert error">This link is missing its reset token.</p>}</>}
  {error&&<p className="alert error" role="alert">{error}</p>}{message&&<p className="alert success" role="status">{message}</p>}
  <button className="primary full" disabled={busy||(kind==="reset"&&!token)}>{busy?"Please wait…":kind==="reset"?"Update password":"Send email"}</button></form>}
  <p className="switch-auth"><a className="link-button" href="/">Return to sign in</a></p></div></section></main>;
}
