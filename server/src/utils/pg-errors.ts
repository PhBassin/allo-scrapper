/** PostgreSQL SQLSTATE of a unique-constraint violation. */
const PG_UNIQUE_VIOLATION = '23505';

/** True when a query failed because a row with the same unique key exists. */
export function isUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const e = error as { code?: unknown; message?: unknown };
  if (e.code === PG_UNIQUE_VIOLATION) {
    return true;
  }
  return typeof e.message === 'string' && e.message.includes('duplicate key');
}
