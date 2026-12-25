import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const { Pool } = pg;

export async function runMigrations(databaseUrl: string): Promise<void> {
  const pool = new Pool({ connectionString: databaseUrl });
  try {
    const currentDir = dirname(fileURLToPath(import.meta.url));
    const schemaPath = join(currentDir, 'schema.sql');
    const sql = await readFile(schemaPath, 'utf8');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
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
