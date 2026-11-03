import { config } from 'dotenv';
import { Pool } from 'pg';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

config();

async function runMigrations() {
  const databaseUrl = process.env.DATABASE_URL;

  if (!databaseUrl) {
    throw new Error('DATABASE_URL is not configured');
  }

  const pool = new Pool({
    connectionString: databaseUrl,
  });

  try {
    // Create migration tracking table if it doesn't exist
    await pool.query(`
            CREATE TABLE IF NOT EXISTS schema_migrations (
                id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
                filename TEXT NOT NULL UNIQUE,
                applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            );
        `);

    const migrationsDirectory = join(
      process.cwd(),
      'src',
      'database',
      'migrations',
    );

    // Find all SQL migration files
    const files = (await readdir(migrationsDirectory))
      .filter((file) => file.endsWith('.sql'))
      .sort();

    // Retrieve previously executed migrations
    const result = await pool.query('SELECT filename FROM schema_migrations');

    const appliedMigrations = new Set(result.rows.map((row) => row.filename));

    for (const file of files) {
      if (appliedMigrations.has(file)) {
        console.log(`Skipping ${file}`);
        continue;
      }

      console.log(`Running ${file}`);

      const filePath = join(migrationsDirectory, file);
      const sql = await readFile(filePath, 'utf-8');

      const client = await pool.connect();

      try {
        await client.query('BEGIN');

        await client.query(sql);

        await client.query(
          `INSERT INTO schema_migrations (filename)
                    VALUES ($1)`,
          [file],
        );

        await client.query('COMMIT');

        console.log(`Successfully applied ${file}`);
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    }
    console.log('Migration process completed.');
  } finally {
    await pool.end();
  }
}

runMigrations().catch((error) => {
  console.error('Migration failed: ', error);
  process.exitCode = 1;
});
