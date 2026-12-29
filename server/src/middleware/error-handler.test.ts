import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { errorHandler } from './error-handler.js';
import { AppError, AuthError, InvalidCredentialsError, ValidationError, TheaterNotFoundError, TooManyRequestsError } from '../utils/errors.js';

describe('Error Handler Middleware', () => {
  let app: express.Application;
  let originalNodeEnv: string | undefined;

  beforeEach(() => {
    originalNodeEnv = process.env.NODE_ENV;
    app = express();
    app.use(express.json());
  });

  afterEach(() => {
    process.env.NODE_ENV = originalNodeEnv;
  });

  describe('TooManyRequestsError', () => {
    it.each([
      [42, '42'],
      [1.2, '2'],
      [0, '1'],
    ])('answers 429 with a whole Retry-After of at least one second (%s -> %s)', async (seconds, header) => {
      app.get('/error-429', (_req, _res, next) => {
        next(new TooManyRequestsError('Too many attempts', seconds));
      });
      app.use(errorHandler);

      const response = await request(app).get('/error-429');

      expect(response.status).toBe(429);
      expect(response.headers['retry-after']).toBe(header);
      expect(response.body).toEqual({ success: false, error: 'Too many attempts' });
    });

    it('sets no Retry-After on the other errors', async () => {
      app.get('/error-400', (_req, _res, next) => next(new ValidationError('Bad input')));
      app.use(errorHandler);

      const response = await request(app).get('/error-400');

      expect(response.headers['retry-after']).toBeUndefined();
    });
  });

  describe('error code', () => {
    it('tells a wrong password apart from the other 401s', async () => {
      app.get('/wrong-password', (_req, _res, next) => next(new InvalidCredentialsError('Invalid credentials')));
      app.get('/no-session', (_req, _res, next) => next(new AuthError('User not authenticated')));
      app.use(errorHandler);

      const wrongPassword = await request(app).get('/wrong-password');
      expect(wrongPassword.status).toBe(401);
      expect(wrongPassword.body).toEqual({
        success: false,
        error: 'Invalid credentials',
        code: 'INVALID_CREDENTIALS',
      });

      const noSession = await request(app).get('/no-session');
      expect(noSession.status).toBe(401);
      expect(noSession.body).toEqual({ success: false, error: 'User not authenticated' });
    });

    it('does not expose the code of an error that is not ours', async () => {
      app.get('/foreign', (_req, _res, next) => {
        next(Object.assign(new Error('Bad request'), { statusCode: 400, code: 'ECONNRESET' }));
      });
      app.use(errorHandler);

      const response = await request(app).get('/foreign');

      expect(response.body).toEqual({ success: false, error: 'Bad request' });
    });
  });

  describe('Non-production environment (development/test)', () => {
    beforeEach(() => {
      process.env.NODE_ENV = 'test';
    });

    it('should pass through the original message and details for 5xx AppError', async () => {
      app.get('/error-500', (_req, _res, next) => {
        next(new AppError('Database connection failed', 500, [{ code: 'ECONNREFUSED' }]));
      });
      app.use(errorHandler);

      const response = await request(app).get('/error-500');
      expect(response.status).toBe(500);
      expect(response.body).toEqual({
        success: false,
        error: 'Database connection failed',
        details: [{ code: 'ECONNREFUSED' }],
      });
    });

    it('should pass through the original message for generic 500 error', async () => {
      app.get('/error-generic', (_req, _res, next) => {
        next(new Error('Something went horribly wrong internally'));
      });
      app.use(errorHandler);

      const response = await request(app).get('/error-generic');
      expect(response.status).toBe(500);
      expect(response.body).toEqual({
        success: false,
        error: 'Something went horribly wrong internally',
      });
    });
  });

  describe('Production environment', () => {
    beforeEach(() => {
      process.env.NODE_ENV = 'production';
    });

    it('should sanitize 5xx AppError message and omit details', async () => {
      app.get('/error-500-prod', (_req, _res, next) => {
        next(new AppError('Database connection failed', 500, [{ code: 'ECONNREFUSED' }]));
      });
      app.use(errorHandler);

      const response = await request(app).get('/error-500-prod');
      expect(response.status).toBe(500);
      expect(response.body).toEqual({
        success: false,
        error: 'Internal server error',
      });
    });

    it('should sanitize generic unhandled 500 error message', async () => {
      app.get('/error-generic-prod', (_req, _res, next) => {
        next(new Error('System-level memory leak / stack overflow'));
      });
      app.use(errorHandler);

      const response = await request(app).get('/error-generic-prod');
      expect(response.status).toBe(500);
      expect(response.body).toEqual({
        success: false,
        error: 'Internal server error',
      });
    });

    it('should return 404 and preserve message for TheaterNotFoundError', async () => {
      app.get('/error-theater', (_req, _res, next) => {
        next(new TheaterNotFoundError('C0153'));
      });
      app.use(errorHandler);

      const response = await request(app).get('/error-theater');
      expect(response.status).toBe(404);
      expect(response.body).toEqual({
        success: false,
        error: 'Theater not found: C0153',
      });
    });

    it('should NOT sanitize or strip details from 4xx errors (e.g., Validation Errors)', async () => {
      app.get('/error-400-prod', (_req, _res, next) => {
        next(new ValidationError('Invalid user input', [{ field: 'email', message: 'Email must be valid' }]));
      });
      app.use(errorHandler);

      const response = await request(app).get('/error-400-prod');
      expect(response.status).toBe(400);
      expect(response.body).toEqual({
        success: false,
        error: 'Invalid user input',
        details: [{ field: 'email', message: 'Email must be valid' }],
      });
    });
  });
});
