export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

/**
 * Check a password that is being set (account creation, self-service change,
 * admin reset). Never called on login: existing hashes are not re-checked.
 *
 * Follows NIST SP 800-63B: length only, no composition rules. Length counts
 * Unicode code points, so a passphrase in any script gets the same budget.
 * The minimum ignores surrounding spaces (so a run of spaces is not a
 * password); the maximum counts the raw value.
 *
 * Takes `unknown` because callers pass request-body values: anything that is
 * not a string is refused here instead of throwing further down.
 *
 * Returns a user-facing message, or null when the password is acceptable.
 */
export function validatePasswordStrength(password: unknown): string | null {
  if (typeof password !== 'string') {
    return 'Password must be a string';
  }
  if ([...password.trim()].length < PASSWORD_MIN_LENGTH) {
    return `Password must be at least ${PASSWORD_MIN_LENGTH} characters`;
  }
  if ([...password].length > PASSWORD_MAX_LENGTH) {
    return `Password must be at most ${PASSWORD_MAX_LENGTH} characters`;
  }
  return null;
}
