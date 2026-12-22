import { createContext, useEffect, useMemo, useSyncExternalStore } from 'react'
import { AuthWebService } from '@authcore/core-web'
import type {
  AuthWebRoutesInterface,
  AuthResponse,
  AuthResponseTransformers,
  SignInResult,
  TwoFactorChallengeResponse,
  TwoFactorSetupResult,
} from '@authcore/core-web'
import type { PublicUser } from '@authcore/types'

export interface AuthContextValue<TUser extends PublicUser = PublicUser> {
  user: TUser | null
  isLoading: boolean
  isAuthenticated: boolean
  error: string | null
  signUp(email: string, password: string): Promise<AuthResponse<TUser>>
  /**
   * Sign in with email + password. Returns a discriminated union — narrow with
   * `'requires2FA' in result` to handle 2FA-enabled accounts. When it's a
   * challenge, pass the challengeToken to `verifyTwoFactor` (or
   * `useRecoveryCode`) along with the user's code.
   */
  signIn(email: string, password: string): Promise<SignInResult<TUser>>
  signOut(): Promise<void>
  verifyEmail(token: string): Promise<void>
  /** Ask for a new verification email. Resolves whether or not the account exists. */
  resendVerification(email: string): Promise<void>
  forgotPassword(email: string): Promise<void>
  resetPassword(token: string, password: string): Promise<void>
  invite(email: string, role?: string): Promise<void>
  acceptInvitation(token: string, password: string): Promise<AuthResponse<TUser>>
  refreshUser(): Promise<void>
  /** Exchange the current refresh token for a fresh JWT + rotated refresh token. */
  refresh(): Promise<AuthResponse<TUser>>
  /** Revoke the current refresh token server-side and clear local state. */
  revokeSession(): Promise<void>
  /** Build the OAuth start URL for a provider (e.g. for use in a styled `<a>` tag). */
  oauthStartUrl(providerId: string): string
  /** Navigate the current window to the OAuth start URL for a provider. */
  signInWithProvider(providerId: string): void
  /**
   * Handle the OAuth callback on the landing page the server redirected to.
   * In cookie mode fetches `/me`. In api mode reads the token from the URL fragment.
   * Resolves to a 2FA challenge when the account has it enabled.
   */
  handleOAuthCallback(): Promise<TwoFactorChallengeResponse | void>
  /**
   * Start a passwordless sign-in by sending a magic-link email. Resolves
   * successfully whether the email exists or not (enumeration-safe).
   */
  signInWithMagicLink(email: string): Promise<void>
  /**
   * Handle the magic-link landing page. Exchanges `?token=…` for a session
   * via the server (when present), or reads `#token=…&refreshToken=…` from
   * the fragment (api-mode redirect), then populates auth state.
   * Resolves to a 2FA challenge when the account has it enabled.
   */
  handleMagicLinkCallback(): Promise<TwoFactorChallengeResponse | void>
  /** Begin 2FA enrollment. Returns secret + otpauth URL + 10 recovery codes. */
  setupTwoFactor(): Promise<TwoFactorSetupResult>
  /** Confirm 2FA enrollment by verifying the first authenticator code. */
  enableTwoFactor(code: string): Promise<void>
  /** Disable 2FA. Requires the user's current password. */
  disableTwoFactor(password: string): Promise<void>
  /** Complete a 2FA-pending sign-in with a TOTP code. */
  verifyTwoFactor(challengeToken: string, code: string): Promise<AuthResponse<TUser>>
  /** Complete a 2FA-pending sign-in with a single-use recovery code. */
  useRecoveryCode(challengeToken: string, code: string): Promise<AuthResponse<TUser>>
}

// Context is typed with the base PublicUser. useAuth<TUser>() narrows via a type assertion,
// the same opt-in pattern used by next-auth's session augmentation.
export const AuthContext = createContext<AuthContextValue<PublicUser> | null>(null)

export interface AuthProviderProps<TUser extends PublicUser = PublicUser> {
  baseUrl: string
  mode?: 'api' | 'cookie'
  storageKey?: string
  persistSession?: boolean
  /** Only needed when the server sets a custom `session.cookieName`: `${cookieName}_csrf`. */
  csrfCookieName?: string
  routes?: AuthWebRoutesInterface
  children: React.ReactNode
  /**
   * Map your backend's sign-in / sign-up / accept-invitation response to `{ user, token? }`.
   * Use this when your backend returns a different JSON shape, e.g. `{ data: { user }, access_token }`.
   */
  transformAuthResponse?: AuthResponseTransformers<TUser>['transformAuthResponse']
  /**
   * Map your backend's /me response to a user object.
   * Use this when your backend returns a different shape for the current-user endpoint.
   * Return any shape you want — pair with `useAuth<YourUserType>()` to get it fully typed.
   */
  transformUser?: AuthResponseTransformers<TUser>['transformUser']
  /**
   * Map your backend's error body to an error message string.
   * Use this when your backend returns errors as `{ message }`, `{ errors: [] }`, etc.
   */
  transformError?: AuthResponseTransformers<TUser>['transformError']
  /**
   * Provide a custom HTTP client (e.g. an Axios adapter) to replace the built-in fetch client.
   * When supplied, `baseUrl`, `mode`, and `storageKey` are ignored for request handling.
   */
  httpClient?: { get<T>(path: string): Promise<T>; post<T>(path: string, body?: unknown): Promise<T> }
}

export function AuthProvider<TUser extends PublicUser = PublicUser>({
  baseUrl,
  mode = 'api',
  storageKey = 'authcore_token',
  persistSession = true,
  csrfCookieName,
  routes,
  children,
  transformAuthResponse,
  transformUser,
  transformError,
  httpClient,
}: AuthProviderProps<TUser>) {
  // Compared by value, so that `routes={{ … }}` inline does not reset the session on every render.
  const routesKey = JSON.stringify(routes)
  const service = useMemo(
    () =>
      new AuthWebService<TUser>(
        {
          baseUrl,
          mode,
          persistSession,
          storageKey,
          token: '',
          refreshToken: null,
          user: null,
          error: null,
          isLoading: true,
          isAuthenticated: false,
        },
        routes,
        {
          ...(httpClient ? { httpClient } : {}),
          ...(csrfCookieName ? { csrfCookieName } : {}),
          transformers: {
            ...(transformAuthResponse ? { transformAuthResponse } : {}),
            ...(transformUser ? { transformUser } : {}),
            ...(transformError ? { transformError } : {}),
          },
        },
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [baseUrl, mode, storageKey, persistSession, csrfCookieName, routesKey],
  )

  const state = useSyncExternalStore(
    (cb) => service.subscribe(cb),
    () => service.getState(),
    // Server snapshot — Next.js / static SSR call this during prerender. We
    // return the initial unauthenticated state (no cookies/localStorage are
    // available server-side anyway). The client immediately re-runs
    // refreshUser() in the useEffect below to populate the real session.
    () => service.getState(),
  )

  useEffect(() => {
    service.refreshUser().catch(() => {})
  }, [service])

  const value: AuthContextValue<TUser> = {
    user: state.user,
    isLoading: state.isLoading,
    isAuthenticated: state.isAuthenticated,
    error: state.error,
    signUp: (email, password) => service.signUp({ email, password }),
    signIn: (email, password) => service.signIn({ email, password }),
    signOut: () => service.signOut(),
    verifyEmail: (token) => service.verifyEmail(token),
    resendVerification: (email) => service.resendVerification(email),
    forgotPassword: (email) => service.forgotPassword(email),
    resetPassword: (token, password) => service.resetPassword(token, password),
    invite: (email, role) => service.invite(email, role),
    acceptInvitation: (token, password) => service.acceptInvitation(token, password),
    refreshUser: () => service.refreshUser(),
    refresh: () => service.refresh(),
    revokeSession: () => service.revokeSession(),
    oauthStartUrl: (providerId) => service.oauthStartUrl(providerId),
    signInWithProvider: (providerId) => service.signInWithProvider(providerId),
    handleOAuthCallback: () => service.handleOAuthCallback(),
    signInWithMagicLink: (email) => service.signInWithMagicLink(email),
    handleMagicLinkCallback: () => service.handleMagicLinkCallback(),
    setupTwoFactor: () => service.setupTwoFactor(),
    enableTwoFactor: (code) => service.enableTwoFactor(code),
    disableTwoFactor: (password) => service.disableTwoFactor(password),
    verifyTwoFactor: (challengeToken, code) => service.verifyTwoFactor(challengeToken, code),
    useRecoveryCode: (challengeToken, code) => service.useRecoveryCode(challengeToken, code),
  }

  return (
    <AuthContext.Provider value={value as AuthContextValue<PublicUser>}>
      {children}
    </AuthContext.Provider>
  )
}
