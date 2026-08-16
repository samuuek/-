import { execFileSync, execSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("compiled database runtime", () => {
  it("loads the initial migration when opened from dist", () => {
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
      const table = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'videos'").get();
      db.close();
      if (table === undefined) process.exit(1);
    `;

    try {
      expect(() => execFileSync(process.execPath, ["-e", script], { stdio: "pipe" })).not.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
