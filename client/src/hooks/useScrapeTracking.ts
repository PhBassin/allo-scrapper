import { useCallback, useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { triggerScrape, triggerTheaterScrape, getScrapeStatus } from '../api/client';
import { getScrapeTriggerError } from '../utils/scrapeError.js';

/** Where the last single-theater scrape request of a theater stands. */
export interface SingleScrapeState {
  isPending: boolean;
  /** Message to show when the scrape was refused. */
  error: string | null;
}

/** By theater id; a theater without any request has no entry. */
export type SingleScrapes = Partial<Record<string, SingleScrapeState>>;

function withoutErrors(scrapes: SingleScrapes): SingleScrapes {
  return Object.fromEntries(Object.entries(scrapes).filter(([, scrape]) => scrape?.isPending));
}

/**
 * Tracks the visibility of the scrape progress panel and orchestrates the
 * single-/all-theater scrape actions.
 *
 * On mount, restores the panel if a scrape is already running server-side so
 * the user doesn't lose visibility into an in-flight job.
 */
export function useScrapeTracking() {
  const queryClient = useQueryClient();
  const [showProgress, setShowProgress] = useState(false);
  const [singleScrapes, setSingleScrapes] = useState<SingleScrapes>({});

  // Restore panel if a scrape is already running when the page mounts
  useEffect(() => {
    getScrapeStatus()
      .then((status) => {
        if (status.isRunning) setShowProgress(true);
      })
      .catch(() => {
        // Non-critical — ignore errors checking status
      });
  }, []);

  const handleScrapeStart = useCallback(() => {
    setShowProgress(true);
  }, []);

  const handleScrapeComplete = useCallback(() => {
    setTimeout(() => {
      setShowProgress(false);
      queryClient.invalidateQueries({ queryKey: ['theaters'] });
    }, 2000);
  }, [queryClient]);

  const triggerAll = async () => {
    setSingleScrapes(withoutErrors);
    await triggerScrape();
  };

  /** Never rejects: a refusal is reported through `singleScrapes`. */
  const triggerSingle = async (theaterId: string) => {
    const update = (state: SingleScrapeState) =>
      setSingleScrapes((current) => ({ ...current, [theaterId]: state }));

    update({ isPending: true, error: null });
    let error: string | null = null;
    try {
      await triggerTheaterScrape(theaterId);
    } catch (err) {
      error = getScrapeTriggerError(err);
    }
    update({ isPending: false, error });
    if (error === null) handleScrapeStart();
  };

  return {
    showProgress,
    setShowProgress,
    handleScrapeStart,
    handleScrapeComplete,
    triggerAll,
    triggerSingle,
    singleScrapes,
  };
}