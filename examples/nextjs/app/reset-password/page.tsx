'use client'
import { useState } from 'react'
import Link from 'next/link'
import { useAuth } from '@authcore/nextjs/client'

export default function ResetPasswordPage() {
  const { resetPassword } = useAuth()
  const [done, setDone] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setError(null)
    const token = new URLSearchParams(window.location.search).get('token') ?? ''
    try {
      await resetPassword(token, String(new FormData(e.currentTarget).get('password')))
      setDone(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reset failed')
    }
  }

  return (
    <main>
      <h1>Choose a new password</h1>
      <div className="card">
        {done ? (
          <p className="success">
            Password changed. <Link href="/login">Sign in</Link>
          </p>
        ) : (
          <form onSubmit={onSubmit}>
            {error && <p className="error">{error}</p>}
            <label>
              New password (min 8 chars)
              <input name="password" type="password" required minLength={8} autoComplete="new-password" />
            </label>
            <button type="submit">Change password</button>
          </form>
        )}
      </div>
    </main>
  )
}
