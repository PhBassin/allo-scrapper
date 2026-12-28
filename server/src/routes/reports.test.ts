import { describe, it, expect, vi, beforeEach } from 'vitest';
import router from './reports.js';
import { getRouteHandler } from '../test-utils/route-handler.js';
import * as reportQueries from '../db/report-queries.js';
import { db } from '../db/internal/client.js';

// Mock dependencies
vi.mock('../middleware/auth.js', async () => {
  const { mockAuthPassthrough } = await import('../test-utils/auth.js');
  return mockAuthPassthrough();
});
vi.mock('../db/internal/client.js', () => ({
  db: {
    query: vi.fn()
  }
}));

vi.mock('../db/report-queries.js', () => ({
  getScrapeReports: vi.fn(),
  getScrapeReport: vi.fn()
}));

vi.mock('../db/scrape-attempt-queries.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../db/scrape-attempt-queries.js')>()),
  getScrapeAttemptsByReport: vi.fn(),
}));

vi.mock('../utils/logger.js', () => ({
  logger: {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
  }
}));


describe('Routes - Reports', () => {
  let mockRes: any;
  let mockReq: any;
  let mockNext: any;
  let mockApp: any;

  beforeEach(() => {
    vi.clearAllMocks();
    mockApp = {
      get: vi.fn((key: string) => {
        if (key === 'db') return db;
        return undefined;
      })
    };
    mockRes = {
      json: vi.fn().mockReturnThis(),
      status: vi.fn().mockReturnThis(),
    };
    mockNext = vi.fn();
  });

  describe('GET /', () => {
    it('should clamp pageSize to 100 even if requested higher', async () => {
      mockReq = {
        query: {
          page: '1',
          pageSize: '1000' // Requesting excessive page size
        },
        app: mockApp
      };

      (reportQueries.getScrapeReports as any).mockResolvedValue({ reports: [], total: 0 });

      const handler = getRouteHandler(router, '/', 'get');
      expect(handler).toBeDefined();
      await handler(mockReq, mockRes, mockNext);

      // Verify that getScrapeReports was called with clamped limit
      expect(reportQueries.getScrapeReports).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
        limit: 100 // Should be clamped to 100
      }));
    });

    it('should use default pageSize of 20 if not provided', async () => {
      mockReq = {
        query: {},
        app: mockApp
      };

      (reportQueries.getScrapeReports as any).mockResolvedValue({ reports: [], total: 0 });

      const handler = getRouteHandler(router, '/', 'get');
      await handler(mockReq, mockRes, mockNext);

      expect(reportQueries.getScrapeReports).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
        limit: 20
      }));
    });

    it('should handle negative page numbers gracefully (default to 1)', async () => {
      mockReq = {
        query: {
          page: '-5'
        },
        app: mockApp
      };

      (reportQueries.getScrapeReports as any).mockResolvedValue({ reports: [], total: 0 });

      const handler = getRouteHandler(router, '/', 'get');
      await handler(mockReq, mockRes, mockNext);

      expect(reportQueries.getScrapeReports).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
        offset: 0 // (1 - 1) * 20 = 0
      }));
    });
  });

  describe('GET /:id/details', () => {
    it('should return report details with grouped attempts and calculated summary statistics', async () => {
      mockReq = {
        params: { id: '42' },
        app: mockApp,
      };

      const mockReport = { id: 42, status: 'success', trigger_type: 'manual' };
      const mockAttempts = [
        { id: 1, report_id: 42, theater_id: 'theater-1', status: 'success' },
        { id: 2, report_id: 42, theater_id: 'theater-1', status: 'failed' },
        { id: 3, report_id: 42, theater_id: 'theater-2', status: 'success' },
        { id: 4, report_id: 42, theater_id: 'theater-2', status: 'rate_limited' },
        { id: 5, report_id: 42, theater_id: 'theater-3', status: 'pending' },
      ];

      vi.mocked(reportQueries.getScrapeReport).mockResolvedValue(mockReport as any);
      
      const { getScrapeAttemptsByReport } = await import('../db/scrape-attempt-queries.js');
      vi.mocked(getScrapeAttemptsByReport).mockResolvedValue(mockAttempts as any);

      const handler = getRouteHandler(router, '/:id/details', 'get');
      expect(handler).toBeDefined();
      await handler(mockReq, mockRes, mockNext);

      expect(reportQueries.getScrapeReport).toHaveBeenCalledWith(expect.anything(), 42);
      expect(getScrapeAttemptsByReport).toHaveBeenCalledWith(expect.anything(), 42);

      expect(mockRes.json).toHaveBeenCalledWith({
        success: true,
        data: {
          report: mockReport,
          attempts: {
            'theater-1': [mockAttempts[0], mockAttempts[1]],
            'theater-2': [mockAttempts[2], mockAttempts[3]],
            'theater-3': [mockAttempts[4]],
          },
          summary: {
            total_attempts: 5,
            successful: 2,
            partial: 0,
            failed: 1,
            rate_limited: 1,
            not_attempted: 0,
            pending: 1,
          },
          resumable_count: 2,
        },
      });
    });

    it('counts as resumable exactly the partial, failed, rate_limited and not_attempted attempts', async () => {
      mockReq = { params: { id: '20' }, app: mockApp };
      const statuses = [
        'success', 'success', 'success',
        'partial', 'partial',
        'failed',
        'rate_limited',
        'not_attempted', 'not_attempted', 'not_attempted',
        'pending', 'pending',
      ];
      const mockAttempts = statuses.map((status, i) => ({
        id: i + 1,
        report_id: 20,
        theater_id: `C00${i}`,
        theater_name: `Cinéma ${i}`,
        date: '2026-03-10',
        status,
      }));
      vi.mocked(reportQueries.getScrapeReport).mockResolvedValue({ id: 20, status: 'partial_success' } as any);
      const { getScrapeAttemptsByReport } = await import('../db/scrape-attempt-queries.js');
      vi.mocked(getScrapeAttemptsByReport).mockResolvedValue(mockAttempts as any);

      const handler = getRouteHandler(router, '/:id/details', 'get');
      await handler(mockReq, mockRes, mockNext);

      const { data } = mockRes.json.mock.calls[0][0];
      expect(data.resumable_count).toBe(7);
      expect(data.attempts['C000'][0].theater_name).toBe('Cinéma 0');
    });

    it('counts the partial attempts apart and returns what each one missed', async () => {
      mockReq = { params: { id: '22' }, app: mockApp };
      const failed_movies = [{ movie_id: 7, title: 'Film', error: 'boom' }];
      const mockAttempts = [
        { id: 1, report_id: 22, theater_id: 'C0001', date: '2026-03-10', status: 'success', movies_found: 5, failed_movies: null },
        { id: 2, report_id: 22, theater_id: 'C0001', date: '2026-03-11', status: 'partial', movies_found: 14, failed_movies },
      ];
      vi.mocked(reportQueries.getScrapeReport).mockResolvedValue({ id: 22, status: 'partial_success' } as any);
      const { getScrapeAttemptsByReport } = await import('../db/scrape-attempt-queries.js');
      vi.mocked(getScrapeAttemptsByReport).mockResolvedValue(mockAttempts as any);

      const handler = getRouteHandler(router, '/:id/details', 'get');
      await handler(mockReq, mockRes, mockNext);

      const { data } = mockRes.json.mock.calls[0][0];
      expect(data.summary).toEqual({
        total_attempts: 2, successful: 1, partial: 1, failed: 0, rate_limited: 0, not_attempted: 0, pending: 0,
      });
      expect(data.attempts.C0001[1]).toMatchObject({ movies_found: 14, failed_movies });
    });

    it('reports zero resumable attempts for a report without attempts', async () => {
      mockReq = { params: { id: '21' }, app: mockApp };
      vi.mocked(reportQueries.getScrapeReport).mockResolvedValue({ id: 21, status: 'success' } as any);
      const { getScrapeAttemptsByReport } = await import('../db/scrape-attempt-queries.js');
      vi.mocked(getScrapeAttemptsByReport).mockResolvedValue([]);

      const handler = getRouteHandler(router, '/:id/details', 'get');
      await handler(mockReq, mockRes, mockNext);

      const { data } = mockRes.json.mock.calls[0][0];
      expect(data.resumable_count).toBe(0);
      expect(data.attempts).toEqual({});
    });
  });
});
