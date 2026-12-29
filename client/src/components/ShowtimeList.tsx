import { useMemo, memo, useState, useCallback, useRef } from 'react';
import type { Showtime, Movie, Theater } from '../types';
import CalendarPopover from './CalendarPopover';

interface ShowtimeListProps {
  showtimes: Showtime[];
  movie: Movie;
  theater: Theater;
}

function ShowtimeList({ showtimes, movie, theater }: ShowtimeListProps) {
  const [openKey, setOpenKey] = useState<string | null>(null);

  const showtimesByVersion = useMemo(() => showtimes.reduce((acc, showtime) => {
    const version = showtime.version || 'VF';
    if (!acc[version]) acc[version] = [];
    acc[version].push(showtime);
    return acc;
  }, {} as Record<string, Showtime[]>), [showtimes]);

  const versionEntries = Object.entries(showtimesByVersion);

  const handleToggle = useCallback((key: string) => {
    setOpenKey(prev => (prev === key ? null : key));
  }, []);

  const handleClose = useCallback(() => {
    setOpenKey(null);
  }, []);

  if (versionEntries.length === 0) {
    return (
      <p className="text-gray-500 text-sm">Aucune séance disponible</p>
    );
  }

  return (
    <div className="space-y-3">
      {versionEntries.map(([version, versionShowtimes]) => (
        <div key={version} className="border-l-4 border-primary pl-3">
          <p className="text-sm font-semibold text-gray-700 mb-2">{version}</p>
          <div className="flex flex-wrap gap-2">
            {versionShowtimes.map((showtime, index) => {
              const key = `${version}-${showtime.time}-${index}`;
              return (
                <ShowtimeButton
                  key={key}
                  showtime={showtime}
                  showtimes={showtimes}
                  movie={movie}
                  theater={theater}
                  isOpen={openKey === key}
                  onToggle={() => handleToggle(key)}
                  onClose={handleClose}
                />
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

interface ShowtimeButtonProps {
  showtime: Showtime;
  showtimes: Showtime[];
  movie: Movie;
  theater: Theater;
  isOpen: boolean;
  onToggle: () => void;
  onClose: () => void;
}

/** One showtime, with the calendar menu anchored to its button. */
function ShowtimeButton({ showtime, showtimes, movie, theater, isOpen, onToggle, onClose }: ShowtimeButtonProps) {
  const buttonRef = useRef<HTMLButtonElement>(null);

  return (
    <div className="relative">
      <button
        type="button"
        ref={buttonRef}
        onClick={onToggle}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        className={`px-3 py-1 rounded text-sm font-medium transition active:scale-95 cursor-pointer ${
          isOpen
            ? 'bg-primary text-black shadow-sm'
            : 'bg-gray-100 text-gray-700 hover:bg-yellow-100 hover:text-black'
        }`}
      >
        {showtime.time}
      </button>

      {isOpen && (
        <CalendarPopover
          showtime={showtime}
          showtimes={showtimes}
          movie={movie}
          theater={theater}
          anchorRef={buttonRef}
          onClose={onClose}
        />
      )}
    </div>
  );
}

export default memo(ShowtimeList);
