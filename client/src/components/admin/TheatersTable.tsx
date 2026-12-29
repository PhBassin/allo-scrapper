import { useState } from 'react';
import type { Theater } from '../../types';
import LinkButton from '../ui/LinkButton';
import { AdminTable, type AdminTableColumn } from './AdminTable.js';

interface TheatersTableProps {
  theaters: Theater[];
  canScrapeSingle: boolean;
  canUpdate: boolean;
  canDelete: boolean;
  /** Resolves to the message to show in the row when the scrape is refused, else to `null`. */
  onScrapeSingle: (theaterId: string) => Promise<string | null>;
  onEdit: (theater: Theater) => void;
  onDelete: (theater: Theater) => void;
}

const COLUMNS: AdminTableColumn[] = [
  { label: 'ID' },
  { label: 'Name' },
  { label: 'City' },
  { label: 'Actions', align: 'right' },
];

export function TheatersTable({
  theaters,
  canScrapeSingle,
  canUpdate,
  canDelete,
  onScrapeSingle,
  onEdit,
  onDelete,
}: TheatersTableProps) {
  return (
    <AdminTable columns={COLUMNS}>
      {theaters.map((theater) => (
        <TheaterRow
          key={theater.id}
          theater={theater}
          canScrapeSingle={canScrapeSingle}
          canUpdate={canUpdate}
          canDelete={canDelete}
          onScrapeSingle={onScrapeSingle}
          onEdit={onEdit}
          onDelete={onDelete}
        />
      ))}
    </AdminTable>
  );
}

interface TheaterRowProps {
  theater: Theater;
  canScrapeSingle: boolean;
  canUpdate: boolean;
  canDelete: boolean;
  /** Resolves to the message to show in the row when the scrape is refused, else to `null`. */
  onScrapeSingle: (theaterId: string) => Promise<string | null>;
  onEdit: (theater: Theater) => void;
  onDelete: (theater: Theater) => void;
}

function TheaterRow({
  theater,
  canScrapeSingle,
  canUpdate,
  canDelete,
  onScrapeSingle,
  onEdit,
  onDelete,
}: TheaterRowProps) {
  const [isTriggering, setIsTriggering] = useState(false);
  const [scrapeError, setScrapeError] = useState<string | null>(null);

  const handleScrape = async () => {
    setIsTriggering(true);
    setScrapeError(null);
    setScrapeError(await onScrapeSingle(theater.id));
    setIsTriggering(false);
  };

  return (
    <tr className="hover:bg-gray-50">
      <td className="px-6 py-4 whitespace-nowrap">
        <div className="font-mono text-sm text-gray-900">{theater.id}</div>
      </td>
      <td className="px-6 py-4 whitespace-nowrap">
        <div className="text-sm font-bold text-gray-900">{theater.name}</div>
      </td>
      <td className="px-6 py-4 whitespace-nowrap">
        <div className="text-sm text-gray-500">{theater.city ?? '-'}</div>
      </td>
      <td className="px-6 py-4 whitespace-nowrap text-right text-sm font-medium">
        <div className="flex justify-end gap-2">
          {canScrapeSingle && (
            <LinkButton
              variant="success"
              onClick={handleScrape}
              disabled={isTriggering}
              data-testid={`scrape-theater-${theater.id}`}
            >
              Scraper
            </LinkButton>
          )}
          {canUpdate && (
            <LinkButton
              onClick={() => onEdit(theater)}
              data-testid={`edit-theater-${theater.id}`}
            >
              Edit
            </LinkButton>
          )}
          {canDelete && (
            <LinkButton
              variant="danger"
              onClick={() => onDelete(theater)}
              data-testid={`delete-theater-${theater.id}`}
            >
              Delete
            </LinkButton>
          )}
        </div>
        {scrapeError && (
          <p className="mt-1 ml-auto max-w-xs whitespace-normal break-words text-red-600">
            {scrapeError}
          </p>
        )}
      </td>
    </tr>
  );
}