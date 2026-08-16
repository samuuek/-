import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const initialMigration = readFileSync(join(__dirname, "migrations", "001-initial.sql"), "utf8");

export function openDatabase(filePath: string): Database.Database {
  const database = new Database(filePath);

  database.pragma("foreign_keys = ON");
  database.pragma("journal_mode = WAL");
  database.pragma("busy_timeout = 5000");
  database.exec(initialMigration);

  return database;
}
