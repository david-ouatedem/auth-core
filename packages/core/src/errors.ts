export class AuthError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly statusCode: number,
    options?: { cause?: unknown },
  ) {
    super(message, options)
    this.name = 'AuthError'
  }
}

/** Thrown when a single-use token is unknown, expired or already consumed. */
export class InvalidTokenError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InvalidTokenError'
  }
}
