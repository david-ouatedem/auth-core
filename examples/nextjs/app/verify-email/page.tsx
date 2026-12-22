'use client'
import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useAuth } from '@authcore/nextjs/client'

export default function VerifyEmailPage() {
  const { verifyEmail } = useAuth()
  const [status, setStatus] = useState<'pending' | 'done' | 'failed'>('pending')
  const started = useRef(false)

  useEffect(() => {
    // The token is single-use: React Strict Mode must not submit it twice.
    if (started.current) return
    started.current = true
    const token = new URLSearchParams(window.location.search).get('token') ?? ''
    verifyEmail(token).then(
      () => setStatus('done'),
      () => setStatus('failed'),
    )
  }, [verifyEmail])

  return (
    <main>
      <h1>Email verification</h1>
      <div className="card">
        {status === 'pending' && <p className="muted">Checking your link…</p>}
        {status === 'done' && <p className="success">Your email is verified.</p>}
        {status === 'failed' && <p className="error">This link is invalid or has expired.</p>}
        <Link href="/login">Sign in</Link>
      </div>
    </main>
  )
}
