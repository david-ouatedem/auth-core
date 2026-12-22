import { Module, Global } from '@nestjs/common'
import type { DynamicModule, FactoryProvider, ModuleMetadata, Provider } from '@nestjs/common'
import { createAuth as createCoreAuth, DEFAULT_COOKIE_NAME } from '@authcore/core'
import type { AuthHttpOptions } from '@authcore/core'
import type { AuthCoreConfig } from '@authcore/types'
import { AuthController } from './auth.controller.js'
import { AuthGuard } from './auth.guard.js'
import { AuthOptionalGuard } from './auth-optional.guard.js'
import { RolesGuard } from './roles.guard.js'
import { CsrfGuard } from './csrf.guard.js'
import {
  AUTH_CORE,
  AUTH_MODULE_OPTIONS,
  AUTH_COOKIE_NAME,
  AUTH_USE_COOKIES,
  AUTH_CSRF_ENABLED,
} from './constants.js'

/** `useCookies` requires `@nestjs/platform-express`, the default platform. */
export interface AuthModuleOptions
  extends AuthCoreConfig,
    Omit<AuthHttpOptions, 'routes' | 'cookieName'> {}

export interface AuthModuleAsyncOptions
  extends Pick<ModuleMetadata, 'imports'>,
    Pick<FactoryProvider<AuthModuleOptions>, 'useFactory' | 'inject'> {}

// Deliberately not exported from the module: the full config contains `session.secret`.
const AUTH_CONFIG = Symbol('AUTH_CONFIG')

const sharedProviders: Provider[] = [
  {
    provide: AUTH_CORE,
    inject: [AUTH_CONFIG],
    useFactory: (options: AuthModuleOptions) => createCoreAuth(options),
  },
  {
    provide: AUTH_MODULE_OPTIONS,
    inject: [AUTH_CONFIG],
    useFactory: (options: AuthModuleOptions): AuthHttpOptions => ({
      baseUrl: options.baseUrl ?? '',
      useCookies: options.useCookies ?? false,
      ...(options.pages ? { pages: options.pages } : {}),
      ...(options.oauthSuccessRedirect ? { oauthSuccessRedirect: options.oauthSuccessRedirect } : {}),
      ...(options.magicLinkSuccessRedirect
        ? { magicLinkSuccessRedirect: options.magicLinkSuccessRedirect }
        : {}),
    }),
  },
  {
    provide: AUTH_COOKIE_NAME,
    inject: [AUTH_CONFIG],
    useFactory: (options: AuthModuleOptions) => options.session.cookieName ?? DEFAULT_COOKIE_NAME,
  },
  {
    provide: AUTH_USE_COOKIES,
    inject: [AUTH_CONFIG],
    useFactory: (options: AuthModuleOptions) => options.useCookies ?? false,
  },
  {
    provide: AUTH_CSRF_ENABLED,
    inject: [AUTH_CONFIG],
    useFactory: (options: AuthModuleOptions) => options.session.csrf === true,
  },
  AuthGuard,
  AuthOptionalGuard,
  RolesGuard,
  CsrfGuard,
]

/**
 * NestJS module for AuthCore.
 *
 * @example
 * ```ts
 * import { AuthModule } from '@authcore/nestjs'
 *
 * @Module({
 *   imports: [
 *     AuthModule.register({
 *       db: prismaAdapter(prisma),
 *       session: { strategy: 'jwt', secret: process.env.AUTH_SECRET! },
 *     }),
 *   ],
 * })
 * export class AppModule {}
 * ```
 */
@Global()
@Module({})
export class AuthModule {
  static register(options: AuthModuleOptions): DynamicModule {
    return AuthModule.registerAsync({ useFactory: () => options })
  }

  /**
   * Like `register`, but the options come from a factory that can inject
   * providers and may return a promise.
   *
   * @example
   * ```ts
   * AuthModule.registerAsync({
   *   imports: [PrismaModule],
   *   inject: [PrismaService],
   *   useFactory: (prisma: PrismaService) => ({
   *     db: prismaAdapter(prisma),
   *     session: { strategy: 'jwt', secret: process.env.AUTH_SECRET! },
   *   }),
   * })
   * ```
   */
  static registerAsync(options: AuthModuleAsyncOptions): DynamicModule {
    return {
      module: AuthModule,
      imports: options.imports ?? [],
      controllers: [AuthController],
      providers: [
        { provide: AUTH_CONFIG, useFactory: options.useFactory, inject: options.inject ?? [] },
        ...sharedProviders,
      ],
      exports: sharedProviders,
    }
  }
}
