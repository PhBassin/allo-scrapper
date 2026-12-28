import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';
import { errorHandler } from '../middleware/error-handler.js';
import theatersRouter from './theaters.js';

const mockPublishAddTheaterJob = vi.fn();

vi.mock('../services/redis-client.js', () => ({
  getRedisClient: () => ({ publishAddTheaterJob: mockPublishAddTheaterJob }),
}));

vi.mock('../middleware/auth.js', () => ({
  requireAuth: (_req: any, _res: any, next: any) => next(),
}));

vi.mock('../middleware/permission.js', () => ({
  requirePermission: () => (_req: any, _res: any, next: any) => next(),
}));

vi.mock('../middleware/rate-limit.js', () => ({
  publicLimiter: (_req: any, _res: any, next: any) => next(),
  protectedLimiter: (_req: any, _res: any, next: any) => next(),
}));

const URL = 'https://www.allocine.fr/seance/salle_gen_csalle=C0099.html';

// The real service and queries run: only PostgreSQL's answer is simulated.
describe('Routes - Theaters - theater that already exists', () => {
  const query = vi.fn();
  let app: express.Express;

  beforeEach(() => {
    vi.clearAllMocks();
    // The text depends on the server's lc_messages, the code does not
    query.mockRejectedValue(
      Object.assign(new Error('la valeur d’une clé dupliquée rompt la contrainte unique'), { code: '23505' }),
    );
    app = express();
    app.use(express.json());
    app.set('db', { query });
    app.use('/api/theaters', theatersRouter);
    app.use(errorHandler);
  });

  it.each([
    ['by URL', { url: URL }],
    ['manually', { id: 'C0099', name: 'Test', url: URL }],
  ])('answers 409 when it is added %s', async (_mode, body) => {
    const response = await request(app).post('/api/theaters').send(body);

    expect(response.status).toBe(409);
    expect(response.body).toEqual({ success: false, error: 'Theater with this ID already exists' });
  });

  it('creates neither a report nor a Redis job when it is added by URL', async () => {
    await request(app).post('/api/theaters').send({ url: URL });

    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][0]).toContain('INSERT INTO theaters');
    expect(mockPublishAddTheaterJob).not.toHaveBeenCalled();
  });
});
