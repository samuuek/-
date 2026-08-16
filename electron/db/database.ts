import Database from "better-sqlite3";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

interface Migration {
  version: number;
  name: string;
  sql: string;
}

const ACCEPTED_001_TABLES = [
  "platform_accounts",
  "search_jobs",
  "authors",
  "videos",
  "video_metrics",
  "search_job_results",
  "analyses",
  "trending_snapshots",
  "exports",
] as const;

function loadMigrations(): Migration[] {
  const directory = join(__dirname, "migrations");
  const migrations = readdirSync(directory)
    .filter((name) => /^\d{3}-.+\.sql$/.test(name))
    .sort()
    .map((name) => ({
      version: Number(name.slice(0, 3)),
      name,
      sql: readFileSync(join(directory, name), "utf8"),
    }));

  const versions = new Set<number>();
  for (const migration of migrations) {
    if (versions.has(migration.version)) throw new Error(`Duplicate database migration version: ${migration.version}`);
    versions.add(migration.version);
  }
  return migrations;
}

function applyMigrations(database: Database.Database): void {
  const migrations = loadMigrations();
  database.transaction(() => {
    const existingTables = new Set(
      (database.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>)
        .map(({ name }) => name),
    );
    const hadMigrationLedger = existingTables.has("schema_migrations");

    database.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        applied_at TEXT NOT NULL
      )
    `);

    if (!hadMigrationLedger) {
      const acceptedTablesPresent = ACCEPTED_001_TABLES.filter((name) => existingTables.has(name));
      if (acceptedTablesPresent.length > 0 && acceptedTablesPresent.length !== ACCEPTED_001_TABLES.length) {
        throw new Error("Cannot baseline a partial unversioned database schema");
      }
      if (acceptedTablesPresent.length === ACCEPTED_001_TABLES.length) {
        database.prepare(`
          INSERT INTO schema_migrations (version, name, applied_at)
          VALUES (1, '001-initial.sql', ?)
        `).run(new Date().toISOString());
      }
    }

    const applied = database.prepare("SELECT 1 FROM schema_migrations WHERE version = ?");
    const recordApplied = database.prepare(`
      INSERT INTO schema_migrations (version, name, applied_at)
      VALUES (?, ?, ?)
    `);
    for (const migration of migrations) {
      if (applied.get(migration.version) !== undefined) continue;
      database.exec(migration.sql);
      recordApplied.run(migration.version, migration.name, new Date().toISOString());
    }
  })();
}

export function openDatabase(filePath: string): Database.Database {
  const database = new Database(filePath);
  try {
    database.pragma("foreign_keys = ON");
    database.pragma("journal_mode = WAL");
    database.pragma("busy_timeout = 5000");
    applyMigrations(database);
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}
