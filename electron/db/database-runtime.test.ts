import { execFileSync, execSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("compiled database runtime", () => {
  it("copies and loads every ordered migration when opened from dist", () => {
    execSync("npm run build", {
      cwd: process.cwd(),
      stdio: "pipe",
    });
    const dir = mkdtempSync(join(tmpdir(), "radar-built-db-"));
    const databasePath = join(dir, "radar.sqlite");
    const compiledDatabasePath = join(process.cwd(), "dist", "electron", "db", "database.js");
    const script = `
      const { openDatabase } = require(${JSON.stringify(compiledDatabasePath)});
      const db = openDatabase(${JSON.stringify(databasePath)});
      const versions = db.prepare("SELECT version FROM schema_migrations ORDER BY version").all();
      db.close();
      if (JSON.stringify(versions) !== JSON.stringify([{ version: 1 }, { version: 2 }, { version: 3 }, { version: 4 }, { version: 5 }, { version: 6 }])) process.exit(1);
    `;

    try {
      expect(() => execFileSync(process.execPath, ["-e", script], { stdio: "pipe" })).not.toThrow();
      expect(readdirSync(join(process.cwd(), "dist", "electron", "db", "migrations")).sort()).toEqual([
        "001-initial.sql",
        "002-result-snapshots-and-outcomes.sql",
        "003-search-job-recovery.sql",
        "004-trending-discovery-snapshots.sql",
        "005-trending-snapshot-format.sql",
        "006-video-analyses.sql",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);
});
