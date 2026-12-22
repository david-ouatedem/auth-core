'use client'
import { AuthProvider } from '@authcore/nextjs/client'

export function Providers({ children }: { children: React.ReactNode }) {
  // Where app/api/auth/[...authcore]/route.ts is mounted.
  return (
    <AuthProvider baseUrl="/api/auth" mode="cookie">
      {children}
    </AuthProvider>
  )
}
