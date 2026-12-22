import type { AuthWebRoutesInterface } from './types/AuthWebRoutes.interface.js'
import type {
  AuthResponse,
  AuthWebServiceResponseInterface,
  SignInResult,
  TwoFactorChallengeResponse,
  TwoFactorSetupResult,
} from './types/AuthWebService.response.js'
import type { AuthWebStateInterface } from './types/AuthWebState.interface.js'
import type { HttpClient } from './types/HttpClients.interface.js'
import { createFetchAuthClient } from './http-client/createFetchAuthClient.js'
import type { PublicUser } from '@authcore/types'

export interface AuthResponseTransformers<TUser extends PublicUser = PublicUser> {
  /** Map your backend's sign-in / sign-up / accept-invitation / refresh response to { user, token?, refreshToken? } */
  transformAuthResponse?: (raw: unknown) => { user: TUser; token?: string; refreshToken?: string }
  /** Map your backend's /me response to a user object */
  transformUser?: (raw: unknown) => TUser
  /** Map your backend's error body to an error message string */
  transformError?: (body: unknown, status: number) => string
}

/** All route paths with defaults applied. */
interface ResolvedRoutes {
  register: string
  login: string
  logout: string
  me: string
  verifyEmail: string
  resendVerification: string
  forgotPassword: string
  resetPassword: string
  invite: string
  acceptInvitation: string
  refresh: string
  revoke: string
  oauthStart: string
  sendMagicLink: string
  consumeMagicLink: string
  setupTwoFactor: string
  enableTwoFactor: string
  disableTwoFactor: string
  verifyTwoFactor: string
  useRecoveryCode: string
}

const DEFAULT_STORAGE_KEY = 'authcore_token'

/** HTTP status of a failed request, whichever client threw it. Undefined for network failures. */
function statusOf(error: unknown): number | undefined {
  const e = error as { statusCode?: number; status?: number; response?: { status?: number } } | null
  return e?.statusCode ?? e?.status ?? e?.response?.status
}

function isSessionRejected(error: unknown): boolean {
  const status = statusOf(error)
  return status === 401 || status === 403
}

function isChallenge(raw: unknown): raw is TwoFactorChallengeResponse {
  return typeof raw === 'object' && raw !== null && (raw as { requires2FA?: unknown }).requires2FA === true
}

export class AuthWebService<TUser extends PublicUser = PublicUser>
  implements AuthWebServiceResponseInterface<TUser> {
  private state: AuthWebStateInterface<TUser>
  private paths: ResolvedRoutes
  private client: HttpClient
  private listeners: Set<() => void>
  private transformers: AuthResponseTransformers<TUser>
  /** Shared by concurrent callers: a refresh token can only be used once. */
  private pendingRefresh: Promise<AuthResponse<TUser>> | null = null
  /** Bumped whenever the session changes, so a late failure cannot wipe a newer session. */
  private sessionVersion = 0

  constructor(
    initialState: AuthWebStateInterface<TUser>,
    routes?: AuthWebRoutesInterface,
    options?: {
      transformers?: AuthResponseTransformers<TUser>
      httpClient?: HttpClient
      /** Only needed when the server sets a custom `session.cookieName`: `${cookieName}_csrf`. */
      csrfCookieName?: string
    },
  ) {
    this.state = initialState
    this.transformers = options?.transformers ?? {}

    this.state = {
      ...this.state,
      token: this.readStored(this.tokenKey) ?? this.state.token,
      refreshToken: this.readStored(this.refreshTokenKey) ?? this.state.refreshToken,
    }

    this.client = options?.httpClient ?? createFetchAuthClient({
      baseUrl: initialState.baseUrl,
      mode: initialState.mode,
      getToken: () => this.state.token ?? null,
      ...(options?.csrfCookieName ? { csrfCookieName: options.csrfCookieName } : {}),
      ...(this.transformers.transformError ? { transformError: this.transformers.transformError } : {}),
    })

    this.paths = {
      register: routes?.register ?? '/register',
      login: routes?.login ?? '/login',
      logout: routes?.logout ?? '/logout',
      me: routes?.me ?? '/me',
      verifyEmail: routes?.verifyEmail ?? '/verify-email',
      resendVerification: routes?.resendVerification ?? '/resend-verification',
      forgotPassword: routes?.forgotPassword ?? '/forgot-password',
      resetPassword: routes?.resetPassword ?? '/reset-password',
      invite: routes?.invite ?? '/invite',
      acceptInvitation: routes?.acceptInvitation ?? '/accept-invitation',
      refresh: routes?.refresh ?? '/refresh',
      revoke: routes?.revoke ?? '/revoke',
      oauthStart: routes?.oauthStart ?? '/oauth/:provider',
      sendMagicLink: routes?.sendMagicLink ?? '/magic-link',
      consumeMagicLink: routes?.consumeMagicLink ?? '/magic-link/consume',
      setupTwoFactor: routes?.setupTwoFactor ?? '/2fa/setup',
      enableTwoFactor: routes?.enableTwoFactor ?? '/2fa/enable',
      disableTwoFactor: routes?.disableTwoFactor ?? '/2fa/disable',
      verifyTwoFactor: routes?.verifyTwoFactor ?? '/2fa/verify',
      useRecoveryCode: routes?.useRecoveryCode ?? '/2fa/recovery',
    }

    this.listeners = new Set()
  }

  async signIn({ email, password }: { email: string; password: string }): Promise<SignInResult<TUser>> {
    return this.track(async () =>
      this.applySignInResult(await this.client.post<unknown>(this.paths.login, { email, password })),
    )
  }

  async signUp({ email, password }: { email: string; password: string }): Promise<AuthResponse<TUser>> {
    return this.track(async () =>
      this.applySession(await this.client.post<unknown>(this.paths.register, { email, password })),
    )
  }

  async signOut(): Promise<void> {
    return this.track(async () => {
      try {
        await this.client.post(this.paths.logout, this.refreshTokenBody())
      } catch (error) {
        // Forgetting the tokens signs out in api mode. In cookie mode only the server can.
        if (this.state.mode === 'api') this.clearSession()
        throw error
      }
      this.clearSession()
    })
  }

  async verifyEmail(token: string): Promise<void> {
    await this.track(() => this.client.post(this.paths.verifyEmail, { token }))
  }

  async resendVerification(email: string): Promise<void> {
    await this.track(() => this.client.post(this.paths.resendVerification, { email }))
  }

  async forgotPassword(email: string): Promise<void> {
    await this.track(() => this.client.post(this.paths.forgotPassword, { email }))
  }

  async resetPassword(token: string, password: string): Promise<void> {
    await this.track(() => this.client.post(this.paths.resetPassword, { token, password }))
  }

  async invite(email: string, role?: string): Promise<void> {
    await this.track(() => this.authenticated(() => this.client.post(this.paths.invite, { email, role })))
  }

  async acceptInvitation(token: string, password: string): Promise<AuthResponse<TUser>> {
    return this.track(async () =>
      this.applySession(await this.client.post<unknown>(this.paths.acceptInvitation, { token, password })),
    )
  }

  async setupTwoFactor(): Promise<TwoFactorSetupResult> {
    return this.authenticated(() => this.client.post<TwoFactorSetupResult>(this.paths.setupTwoFactor, {}))
  }

  async enableTwoFactor(code: string): Promise<void> {
    await this.authenticated(() => this.client.post(this.paths.enableTwoFactor, { code }))
  }

  async disableTwoFactor(password: string): Promise<void> {
    await this.authenticated(() => this.client.post(this.paths.disableTwoFactor, { password }))
  }

  async verifyTwoFactor(challengeToken: string, code: string): Promise<AuthResponse<TUser>> {
    return this.applySession(
      await this.client.post<unknown>(this.paths.verifyTwoFactor, { challengeToken, code }),
    )
  }

  async useRecoveryCode(challengeToken: string, code: string): Promise<AuthResponse<TUser>> {
    return this.applySession(
      await this.client.post<unknown>(this.paths.useRecoveryCode, { challengeToken, code }),
    )
  }

  async refresh(): Promise<AuthResponse<TUser>> {
    this.pendingRefresh ??= this.exclusively(() => this.rotateSession()).finally(() => {
      this.pendingRefresh = null
    })
    return this.pendingRefresh
  }

  async revokeSession(): Promise<void> {
    try {
      await this.client.post(this.paths.revoke, this.refreshTokenBody())
    } catch {
      // Best-effort
    }
    this.clearSession()
  }

  oauthStartUrl(providerId: string): string {
    const path = this.paths.oauthStart.replace(':provider', encodeURIComponent(providerId))
    return `${this.state.baseUrl}${path}`
  }

  signInWithProvider(providerId: string): void {
    if (typeof window === 'undefined') return
    window.location.href = this.oauthStartUrl(providerId)
  }

  async handleOAuthCallback(): Promise<TwoFactorChallengeResponse | void> {
    if (typeof window === 'undefined') return
    return this.readFragment() ?? this.refreshUser()
  }

  async signInWithMagicLink(email: string): Promise<void> {
    await this.client.post(this.paths.sendMagicLink, { email })
  }

  async handleMagicLinkCallback(): Promise<TwoFactorChallengeResponse | void> {
    if (typeof window === 'undefined') return

    const url = new URL(window.location.href)
    const token = url.searchParams.get('token')
    if (!token) return this.readFragment() ?? this.refreshUser()

    // The token is single-use: keep it out of the browser history whatever happens next.
    url.searchParams.delete('token')
    window.history.replaceState({}, '', url.toString())

    const result = this.applySignInResult(
      await this.client.get<unknown>(`${this.paths.consumeMagicLink}?token=${encodeURIComponent(token)}`),
    )
    if (isChallenge(result)) return result
  }

  async refreshUser(): Promise<void> {
    return this.track(async () => {
      const version = this.sessionVersion
      try {
        const raw = await this.authenticated(() => this.client.get<unknown>(this.paths.me))
        const user = this.transformers.transformUser ? this.transformers.transformUser(raw) : (raw as TUser)
        this.setState({ user, isAuthenticated: true })
      } catch (error) {
        // Being offline is not being signed out: only drop the session if the server refused it.
        if (isSessionRejected(error) && version === this.sessionVersion) this.clearSession()
        throw error
      }
    })
  }

  getState() {
    return this.state
  }

  subscribe(listener: () => void) {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  notifyListeners() {
    this.listeners.forEach((listener) => listener())
  }

  // --- internals ---

  private setState(patch: Partial<AuthWebStateInterface<TUser>>): void {
    this.state = { ...this.state, ...patch }
    this.notifyListeners()
  }

  /** Reflect an operation in `isLoading` and `error`. */
  private async track<T>(operation: () => Promise<T>): Promise<T> {
    this.setState({ isLoading: true, error: null })
    try {
      return await operation()
    } catch (error) {
      this.setState({ error: error instanceof Error ? error.message : 'Unknown error' })
      throw error
    } finally {
      this.setState({ isLoading: false })
    }
  }

  /** Run a request that needs a session, renewing an expired access token once. */
  private async authenticated<T>(request: () => Promise<T>): Promise<T> {
    try {
      return await request()
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code
      const expired = statusOf(error) === 401 && code !== 'INVALID_CREDENTIALS'
      if (!expired || (this.state.mode === 'api' && !this.state.refreshToken)) throw error
      try {
        await this.refresh()
      } catch (refreshError) {
        // The original error is the relevant one unless the refresh failed for lack of a server.
        throw (statusOf(refreshError) ?? 500) < 500 ? error : refreshError
      }
      return request()
    }
  }

  private async rotateSession(): Promise<AuthResponse<TUser>> {
    // Another tab may have rotated the tokens since this one loaded them.
    const stored = this.readStored(this.refreshTokenKey)
    if (stored) this.state = { ...this.state, refreshToken: stored }

    const version = this.sessionVersion
    try {
      return this.applySession(await this.client.post<unknown>(this.paths.refresh, this.refreshTokenBody()))
    } catch (error) {
      if (isSessionRejected(error) && version === this.sessionVersion) this.clearSession()
      this.setState({ error: error instanceof Error ? error.message : 'Refresh failed' })
      throw error
    }
  }

  /** Serialize across tabs where the browser supports it. */
  private exclusively<T>(operation: () => Promise<T>): Promise<T> {
    const locks = typeof navigator === 'undefined' ? undefined : navigator.locks
    return locks ? (locks.request(`${this.tokenKey}_refresh`, operation) as Promise<T>) : operation()
  }

  private applySignInResult(raw: unknown): SignInResult<TUser> {
    return isChallenge(raw) ? raw : this.applySession(raw)
  }

  private applySession(raw: unknown): AuthResponse<TUser> {
    const response = this.transformers.transformAuthResponse
      ? this.transformers.transformAuthResponse(raw)
      : (raw as AuthResponse<TUser>)
    this.storeTokens(response.token ?? null, response.refreshToken ?? null)
    this.setState({ user: response.user, isAuthenticated: true, error: null })
    return response
  }

  private clearSession(): void {
    this.storeTokens(null, null)
    this.setState({ user: null, isAuthenticated: false })
  }

  private storeTokens(token: string | null, refreshToken: string | null): void {
    this.sessionVersion++
    this.state = { ...this.state, token: token ?? '', refreshToken }
    this.writeStored(this.tokenKey, token)
    this.writeStored(this.refreshTokenKey, refreshToken)
  }

  /**
   * Take what the server left in the URL fragment after a redirect: either tokens (api mode),
   * which are stored, or a 2FA challenge, which is returned.
   */
  private readFragment(): TwoFactorChallengeResponse | null {
    const params = new URLSearchParams(window.location.hash.slice(1))
    const token = params.get('token')
    const challengeToken = params.get('requires2FA') === 'true' ? params.get('challengeToken') : null
    if (!token && !challengeToken) return null

    const url = new URL(window.location.href)
    url.hash = ''
    window.history.replaceState({}, '', url.toString())

    if (challengeToken) return { requires2FA: true, challengeToken }
    if (this.state.mode === 'api') this.storeTokens(token, params.get('refreshToken'))
    return null
  }

  private refreshTokenBody(): { refreshToken: string } | undefined {
    // In cookie mode the browser sends the httpOnly cookie instead.
    return this.state.refreshToken ? { refreshToken: this.state.refreshToken } : undefined
  }

  private get tokenKey(): string {
    return this.state.storageKey ?? DEFAULT_STORAGE_KEY
  }

  private get refreshTokenKey(): string {
    return `${this.tokenKey}_refresh`
  }

  private get usesStorage(): boolean {
    return typeof window !== 'undefined' && this.state.mode === 'api' && this.state.persistSession
  }

  private readStored(key: string): string | null {
    if (!this.usesStorage) return null
    try {
      return localStorage.getItem(key)
    } catch {
      return null
    }
  }

  private writeStored(key: string, value: string | null): void {
    if (!this.usesStorage) return
    try {
      if (value) localStorage.setItem(key, value)
      else localStorage.removeItem(key)
    } catch {
      // Storage can be full or blocked: the session then lasts as long as the page.
    }
  }
}
