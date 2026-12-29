export class AppError extends Error {
  public statusCode: number;
  public details?: any[];
  /** Stable identifier sent to the client, when it must tell this error from others of the same status. */
  public code?: string;

  constructor(message: string, statusCode: number, details?: any[]) {
    super(message);
    this.name = this.constructor.name;
    this.statusCode = statusCode;
    this.details = details;
    Error.captureStackTrace(this, this.constructor);
  }
}

export class NotFoundError extends AppError {
  constructor(message: string = 'Resource not found') {
    super(message, 404);
  }
}

export class ValidationError extends AppError {
  constructor(message: string, details?: any[]) {
    super(message, 400, details);
  }
}

export class AuthError extends AppError {
  constructor(message: string = 'Unauthorized', statusCode: number = 401) {
    super(message, statusCode);
  }
}

/** Error `code` of a 401 that means "wrong password", not "no valid session". */
export const INVALID_CREDENTIALS_CODE = 'INVALID_CREDENTIALS';

/** The submitted password is wrong: refreshing the session cannot help. */
export class InvalidCredentialsError extends AuthError {
  constructor(message: string) {
    super(message);
    this.code = INVALID_CREDENTIALS_CODE;
  }
}

export class ConflictError extends AppError {
  constructor(message: string = 'Conflict', details?: any[]) {
    super(message, 409, details);
  }
}

export class ServiceUnavailableError extends AppError {
  constructor(message: string = 'Service unavailable') {
    super(message, 503);
  }
}

export class TheaterNotFoundError extends AppError {
  constructor(theaterId: string) {
    super(`Theater not found: ${theaterId}`, 404);
  }
}

/** A 429 whose `Retry-After` header the error handler sets from `retryAfterSeconds`. */
export class TooManyRequestsError extends AppError {
  public retryAfterSeconds: number;

  constructor(message: string, retryAfterSeconds: number) {
    super(message, 429);
    this.retryAfterSeconds = retryAfterSeconds;
  }
}
