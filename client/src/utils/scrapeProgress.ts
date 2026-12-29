import type { ProgressEvent } from '../types/index.js';

export type ProgressUiState = 'running' | 'completed' | 'failed';

export function deriveProgressState(
  latestEvent: ProgressEvent | undefined
): ProgressUiState {
  if (latestEvent?.type === 'completed') return 'completed';
  if (latestEvent?.type === 'failed') return 'failed';
  return 'running';
}

/**
 * Whether `event` belongs to another run than `previousEvent`, or restarts the
 * same one (the server replays its events on every SSE connection).
 * Adding a theater emits no `started`: any event after the end of a run counts,
 * except `completed`. Its run always emitted `started`, so it is a duplicate.
 */
export function opensNewRun(
  previousEvent: ProgressEvent | undefined,
  event: ProgressEvent
): boolean {
  if (event.type === 'started') return true;
  if (event.type === 'completed') return false;
  return deriveProgressState(previousEvent) !== 'running';
}

export function selectCurrentTheater(
  latestEvent: ProgressEvent | undefined
): string | undefined {
  if (latestEvent?.type === 'theater_started') return latestEvent.theater_name;
  if (latestEvent?.type === 'date_started') return latestEvent.theater_name;
  return undefined;
}

export function selectCurrentMovie(
  latestEvent: ProgressEvent | undefined
): string | undefined {
  return latestEvent?.type === 'movie_started' ? latestEvent.movie_title : undefined;
}
