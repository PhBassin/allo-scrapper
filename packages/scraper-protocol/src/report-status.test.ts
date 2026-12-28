import { describe, it, expect } from 'vitest';
import { deriveReportStatus, type AttemptStatus } from './report-status.js';

const attempts = (...statuses: AttemptStatus[]) => statuses.map(status => ({ status }));

const counters = (failed_theaters: number, successful_theaters: number) => ({
  failed_theaters,
  successful_theaters,
});

describe('deriveReportStatus', () => {
  describe('from attempts (priority order)', () => {
    it('is rate_limited as soon as one attempt is rate_limited', () => {
      expect(deriveReportStatus(attempts('success', 'rate_limited', 'not_attempted'), counters(0, 3)))
        .toBe('rate_limited');
    });

    it('is rate_limited even when no attempt succeeded', () => {
      expect(deriveReportStatus(attempts('rate_limited', 'not_attempted'), counters(0, 0)))
        .toBe('rate_limited');
    });

    it('is success when every attempt is success', () => {
      expect(deriveReportStatus(attempts('success', 'success'), counters(1, 0))).toBe('success');
    });

    it('is failed when no attempt is success or partial', () => {
      expect(deriveReportStatus(attempts('failed', 'not_attempted', 'pending'), counters(0, 3)))
        .toBe('failed');
    });

    it('is partial_success when some attempts succeeded and others did not', () => {
      expect(deriveReportStatus(attempts('success', 'failed'), counters(0, 1))).toBe('partial_success');
    });

    it('is partial_success when a success sits next to a not_attempted or pending pair', () => {
      expect(deriveReportStatus(attempts('success', 'not_attempted'), counters(0, 1))).toBe('partial_success');
      expect(deriveReportStatus(attempts('success', 'pending'), counters(0, 1))).toBe('partial_success');
    });

    it.each([
      ['success next to a partial', ['success', 'partial']],
      ['only partial attempts', ['partial', 'partial']],
      ['partial next to a failed', ['partial', 'failed']],
    ] as const)('is partial_success with %s', (_case, statuses) => {
      expect(deriveReportStatus(attempts(...statuses), counters(0, 1))).toBe('partial_success');
    });

    it('is rate_limited even next to a partial attempt', () => {
      expect(deriveReportStatus(attempts('partial', 'rate_limited'), counters(0, 1))).toBe('rate_limited');
    });

    it('ignores the theater counters whenever attempts exist', () => {
      expect(deriveReportStatus(attempts('failed'), counters(0, 5))).toBe('failed');
    });
  });

  describe('with zero attempts (counter-based fallback)', () => {
    it('is success when no theater failed', () => {
      expect(deriveReportStatus([], counters(0, 3))).toBe('success');
    });

    it('is partial_success when some theaters failed and some succeeded', () => {
      expect(deriveReportStatus([], counters(1, 2))).toBe('partial_success');
    });

    it('is failed when every theater failed', () => {
      expect(deriveReportStatus([], counters(2, 0))).toBe('failed');
    });
  });

  describe('with zero attempts in a resume run', () => {
    it('is failed: the resume scraped none of the pending pairs', () => {
      expect(deriveReportStatus([], counters(0, 3), { resumeMode: true })).toBe('failed');
    });

    it('still derives from the attempts when the resume recorded some', () => {
      expect(deriveReportStatus(attempts('success'), counters(0, 1), { resumeMode: true })).toBe('success');
    });
  });
});
