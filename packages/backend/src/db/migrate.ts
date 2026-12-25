import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const { Pool } = pg;

export async function runMigrations(databaseUrl: string): Promise<void> {
  const requiresSsl =
    /[?&]sslmode=(require|verify-full|verify-ca)\b/i.test(databaseUrl) ||
    /\.supabase\.(co|com)\b/i.test(databaseUrl) ||
    process.env.NODE_ENV === 'production';

  const pool = new Pool({
    connectionString: databaseUrl,
    ...(requiresSsl ? { ssl: { rejectUnauthorized: true } } : {})
  });
  try {
    const currentDir = dirname(fileURLToPath(import.meta.url));
    const supabaseMigrationsDir = resolve(currentDir, '../../../../supabase/migrations');
    let sqlFiles: string[] = [];

    try {
      const entries = await readdir(supabaseMigrationsDir);
      sqlFiles = entries
        .filter((name) => name.endsWith('.sql'))
        .sort()
        .map((name) => join(supabaseMigrationsDir, name));
    } catch {
      sqlFiles = [join(currentDir, 'schema.sql')];
    }

    if (sqlFiles.length === 0) {
      sqlFiles = [join(currentDir, 'schema.sql')];
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const filePath of sqlFiles) {
        const sql = await readFile(filePath, 'utf8');
        await client.query(sql);
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

const isMain =
  process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url) === process.argv[1];

if (isMain) {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('DATABASE_URL is required to run migrations');
    process.exit(1);
  }
  runMigrations(databaseUrl)
    .then(() => {
      console.log('VaultS3 database migrations applied successfully.');
    })
    .catch((err) => {
      console.error('Migration failed:', err instanceof Error ? err.message : 'Unknown error');
      process.exit(1);
    });
}
