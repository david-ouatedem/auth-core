'use client'
import { useState } from 'react'
import { useAuth } from '@authcore/nextjs/client'

export default function ForgotPasswordPage() {
  const { forgotPassword } = useAuth()
  const [sent, setSent] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setError(null)
    try {
      await forgotPassword(String(new FormData(e.currentTarget).get('email')))
      setSent(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Request failed')
    }
  }

  return (
    <main>
      <h1>Forgot password</h1>
      <div className="card">
        {sent ? (
          <p className="success">If this account exists, a reset link is on its way.</p>
        ) : (
          <form onSubmit={onSubmit}>
            {error && <p className="error">{error}</p>}
            <label>
              Email
              <input name="email" type="email" required autoComplete="email" />
            </label>
            <button type="submit">Send reset link</button>
          </form>
        )}
      </div>
    </main>
  )
}
