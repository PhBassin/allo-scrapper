import { type DB } from './index.js';
import { logger } from '../utils/logger.js';
import { generateRandomPassword } from './user-queries.js';
import fs from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { hashPassword } from '../utils/password.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/** What the migration runner needs from the database: plain queries. */
export type MigrationDb = Pick<DB, 'query'>;

/**
 * Key of the advisory lock held by `runMigrations` (any fixed bigint; it only
 * has to differ from other advisory locks taken on the same database).
 */
export const MIGRATION_LOCK_KEY = 7_243_900_001;

/**
 * Calculate SHA-256 checksum for migration file content
 * Used to detect if migration files have been modified after application
 * 
 * @param sql - SQL content to hash
 * @returns SHA-256 hash as hex string (64 characters)
 */
export function calculateChecksum(sql: string): string {
  return crypto.createHash('sha256').update(sql, 'utf8').digest('hex');
}

/**
 * Create schema_migrations table if it doesn't exist
 * This table tracks which migrations have been applied and their checksums
 * 
 * @param db - Database client
 */
export async function createSchemaTable(db: MigrationDb): Promise<void> {
  await db.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      checksum TEXT NOT NULL,
      applied_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await db.query(`
    CREATE INDEX IF NOT EXISTS idx_schema_migrations_applied_at 
    ON schema_migrations(applied_at)
  `);

  logger.debug('Schema migrations table verified');
}

/**
 * Read migration SQL file from migrations/ directory
 * 
 * @param filename - Migration filename (e.g., '001_initial.sql')
 * @returns SQL content as string
 */
/**
 * Get the migrations directory path (works in both development and Docker)
 * In Docker: /app/migrations (copied by Dockerfile)
 * In development: /path/to/project/migrations
 * 
 * Detection strategy: Check if running from /app/dist (Docker) or local dev path
 */
function getMigrationsDir(): string {
  // In Docker, __dirname is /app/dist/db
  // In development, __dirname is /path/to/project/server/src/db (compiled to dist/db)
  const isDocker = __dirname.startsWith('/app/dist');
  return isDocker 
    ? path.join('/app', 'migrations')
    : path.join(__dirname, '../../../migrations');
}

/**
 * Read a migration file from the migrations directory
 * 
 * @param filename - Migration filename (e.g., "001_initial_schema.sql")
 * @returns SQL content of the migration file
 */
async function readMigrationFile(filename: string): Promise<string> {
  const migrationsDir = getMigrationsDir();
  const filePath = path.join(migrationsDir, filename);
  return await fs.readFile(filePath, 'utf8');
}

/**
 * Get list of pending migrations that haven't been applied yet
 * Compares migration files in migrations/ directory with schema_migrations table
 * 
 * @param db - Database client
 * @returns Array of migration filenames to apply
 */
export async function getPendingMigrations(db: MigrationDb): Promise<string[]> {
  // Get all migration files
  const migrationsDir = getMigrationsDir();
  const allFiles = await fs.readdir(migrationsDir);
  const migrationFiles = allFiles
    .filter(f => f.endsWith('.sql'))
    .sort(); // Sort by filename (001, 002, etc.)

  // Get applied migrations
  const result = await db.query<{ version: string }>(
    'SELECT version FROM schema_migrations ORDER BY version'
  );
  const appliedVersions = new Set(result.rows.map(r => r.version));

  // Check for applied migrations with missing files
  for (const applied of appliedVersions) {
    if (!migrationFiles.includes(applied)) {
      logger.warn(
        `Migration ${applied} was applied but file not found in migrations/ directory`
      );
    }
  }

  // Return only unapplied migrations
  const pending = migrationFiles.filter(f => !appliedVersions.has(f));
  return pending;
}

/**
 * Apply a single migration and record it in schema_migrations table
 * 
 * @param db - Database client
 * @param filename - Migration filename to apply
 */
export async function applyMigration(db: MigrationDb, filename: string): Promise<void> {
  logger.info(`Applying migration ${filename}...`);

  // Read and execute migration SQL
  const sql = await readMigrationFile(filename);
  await db.query(sql);

  // Calculate and store checksum
  const checksum = calculateChecksum(sql);
  await db.query(
    'INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)',
    [filename, checksum]
  );

  // Special handling for admin seed migration
  if (filename === '007_seed_default_admin.sql') {
    try {
      await handleAdminSeed(db);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.error(`Admin seed handler failed (migration 007): ${msg}`);
      throw error;
    }
  }

  // Special handling for permission-based roles migration
  if (filename === '008_permission_based_roles.sql') {
    try {
      await handleAdminRoleIdSeed(db);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.error(`Admin role seed handler failed (migration 008): ${msg}`);
      throw error;
    }
  }

  logger.info(`Migration ${filename} completed successfully`);
}

/**
 * Verify checksums of already-applied migrations
 * Warns if migration files have been modified after application
 * 
 * @param db - Database client
 * @param migrationFiles - All migration files in migrations/ directory
 */
async function verifyChecksums(db: MigrationDb, migrationFiles: string[]): Promise<void> {
  const result = await db.query<{ version: string; checksum: string }>(
    'SELECT version, checksum FROM schema_migrations'
  );

  for (const row of result.rows) {
    if (!migrationFiles.includes(row.version)) {
      continue; // Skip if file no longer exists (already warned)
    }

    const sql = await readMigrationFile(row.version);
    const currentChecksum = calculateChecksum(sql);

    if (currentChecksum !== row.checksum) {
      logger.warn(
        `Migration ${row.version} checksum mismatch (file modified after application)`
      );
      logger.warn(
        `  Applied checksum: ${row.checksum}`
      );
      logger.warn(
        `  Current checksum: ${currentChecksum}`
      );
    }
  }
}

/**
 * Run all pending migrations in order
 * Main entry point for automatic migration system
 *
 * Holds a PostgreSQL advisory lock for the whole run, so that several server
 * replicas starting together on the same database apply each migration once:
 * the others wait, then find nothing pending.
 *
 * @param db - A single connection (`db.withSession`): the advisory lock belongs
 *   to the session that took it, so it must not be a pool whose queries may
 *   each run on a different connection.
 */
export async function runMigrations(db: MigrationDb): Promise<void> {
  logger.info('Checking for pending database migrations...');

  await acquireMigrationLock(db);
  try {
    await runPendingMigrations(db);
  } catch (error) {
    // A migration that fails between its own BEGIN and COMMIT leaves the
    // session in an aborted transaction, where the unlock below would fail
    // and the lock would stay held. ROLLBACK ends it (it only warns when no
    // transaction is open).
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    try {
      await db.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]);
    } catch (error) {
      // Never hide the migration's own error; the lock goes with the session.
      const msg = error instanceof Error ? error.message : String(error);
      logger.warn(`Could not release the migration lock: ${msg}`);
    }
  }
}

/**
 * Take the migration lock, saying so in the logs when another server instance
 * holds it: the wait has no time limit, since that instance may be applying a
 * long migration.
 */
async function acquireMigrationLock(db: MigrationDb): Promise<void> {
  const attempt = await db.query<{ locked: boolean }>(
    'SELECT pg_try_advisory_lock($1) AS locked',
    [MIGRATION_LOCK_KEY]
  );
  if (attempt.rows[0]?.locked === true) return;

  logger.info('Another server instance is applying migrations, waiting for it to finish...');
  await db.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
  logger.info('Migration lock acquired');
}

async function runPendingMigrations(db: MigrationDb): Promise<void> {
  // Ensure schema_migrations table exists
  await createSchemaTable(db);

  // Get all migration files for checksum verification
  const migrationsDir = getMigrationsDir();
  const allFiles = await fs.readdir(migrationsDir);
  const migrationFiles = allFiles.filter(f => f.endsWith('.sql')).sort();

  // Verify checksums of already-applied migrations
  await verifyChecksums(db, migrationFiles);

  // Get pending migrations
  const pending = await getPendingMigrations(db);

  if (pending.length === 0) {
    logger.info('All migrations up to date');
    return;
  }

  logger.info(`Found ${pending.length} pending migration(s)`);

  // Apply each pending migration
  for (const filename of pending) {
    await applyMigration(db, filename);
  }

  logger.info('All pending migrations applied successfully');
}

/**
 * Handle admin user seeding for migration 007
 * Creates default admin user with random password if no admin exists
 * Logs password prominently for first-time setup
 * 
 * Option C-Enhanced:
 * - If no admins exist and 'admin' username exists with wrong role: fix role
 * - If no admins exist and 'admin' username doesn't exist: create new admin
 * - If any admin exists: skip
 * 
 * NOTE: This function only runs when migration 007 is applied, which means
 * the old `role` TEXT column is still present. Migration 008 will later
 * convert this to `role_id`.
 * 
 * @param db - Database client
 */
async function handleAdminSeed(db: MigrationDb): Promise<void> {
  // Check if any admin exists
  const adminCountResult = await db.query<{ count: string }>(
    `SELECT COUNT(*) as count FROM users WHERE role = 'admin'`
  );
  const adminCount = parseInt(adminCountResult.rows[0].count);

  if (adminCount > 0) {
    logger.info(`Admin user already exists (count: ${adminCount}), skipping seed`);
    return;
  }

  // Check if 'admin' username exists with wrong role (broken migration scenario)
  const existingAdminResult = await db.query<{ id: number; role: string }>(
    `SELECT id, role FROM users WHERE username = 'admin'`
  );

  if (existingAdminResult.rows.length > 0) {
    const { id, role } = existingAdminResult.rows[0];
    logger.warn(`User 'admin' exists with role '${role}' instead of 'admin'`);

    // Fix role
    await db.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [id]);
    logger.warn(`Fixed admin user role (id: ${id})`);
    logger.warn('⚠️  SECURITY: Admin password unchanged - reset via UI or API');
    return;
  }

  // Create new admin user with random password
  const password = generateRandomPassword();
  const passwordHash = await hashPassword(password);

  await db.query(
    `INSERT INTO users (username, password_hash, role) VALUES ($1, $2, $3)`,
    ['admin', passwordHash, 'admin']
  );

  // Log password prominently
  logger.warn('═══════════════════════════════════════════════════════════');
  logger.warn('🔐 DEFAULT ADMIN USER CREATED');
  logger.warn('═══════════════════════════════════════════════════════════');
  logger.warn('Username: admin');
  console.log(`Password: ${password}`);
  logger.warn('═══════════════════════════════════════════════════════════');
  logger.warn('⚠️  SECURITY WARNING:');
  logger.warn('1. Save this password immediately');
  logger.warn('2. Change it after first login');
  logger.warn('3. This password will NOT be logged or shown again');
  logger.warn('═══════════════════════════════════════════════════════════');
}

/**
 * Handle admin user creation/verification after migration 008
 * (permission-based roles migration)
 *
 * After migration 008:
 * - The `role` TEXT column is dropped, `role_id` INTEGER is used instead
 * - The admin role has id=1 (seeded in the migration SQL itself)
 * - This function ensures an admin user exists with role_id pointing to the admin role
 *
 * If migration 007 already ran (admin user exists), migration 008's SQL
 * already migrated role → role_id, so we only need to verify and log.
 * If no admin exists (fresh DB after 008 skip of 007), we create one here.
 *
 * @param db - Database client
 */
async function handleAdminRoleIdSeed(db: MigrationDb): Promise<void> {
  // Get admin role ID
  const adminRoleResult = await db.query<{ id: number }>(
    `SELECT id FROM roles WHERE name = 'admin'`
  );

  if (adminRoleResult.rows.length === 0) {
    logger.error('Admin role not found after migration 008 — this should not happen');
    return;
  }

  const adminRoleId = adminRoleResult.rows[0].id;

  // Check if any admin user exists
  const adminCountResult = await db.query<{ count: string }>(
    `SELECT COUNT(*) as count FROM users WHERE role_id = $1`,
    [adminRoleId]
  );
  const adminCount = parseInt(adminCountResult.rows[0].count);

  if (adminCount > 0) {
    logger.info(`Admin user already exists (count: ${adminCount}), skipping seed`);
    return;
  }

  // No admin user exists — create one (only possible on a completely fresh DB
  // where migration 007 was never applied)
  const password = generateRandomPassword();
  const passwordHash = await hashPassword(password);

  await db.query(
    `INSERT INTO users (username, password_hash, role_id) VALUES ($1, $2, $3)`,
    ['admin', passwordHash, adminRoleId]
  );

  // Log password prominently
  logger.warn('═══════════════════════════════════════════════════════════');
  logger.warn('🔐 DEFAULT ADMIN USER CREATED');
  logger.warn('═══════════════════════════════════════════════════════════');
  logger.warn('Username: admin');
  console.log(`Password: ${password}`);
  logger.warn('═══════════════════════════════════════════════════════════');
  logger.warn('⚠️  SECURITY WARNING:');
  logger.warn('1. Save this password immediately');
  logger.warn('2. Change it after first login');
  logger.warn('3. This password will NOT be logged or shown again');
  logger.warn('═══════════════════════════════════════════════════════════');
}
