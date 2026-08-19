import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "./database";

describe("ordered database migrations", () => {
  const directories: string[] = [];

  afterEach(() => {
    for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
  });

  function databasePath(name: string): string {
    const directory = mkdtempSync(join(tmpdir(), `radar-${name}-`));
    directories.push(directory);
    return join(directory, "radar.sqlite");
  }

  it("applies every migration in order to a fresh database", () => {
    const database = openDatabase(databasePath("fresh-migrations"));

    expect(database.prepare("SELECT version, name FROM schema_migrations ORDER BY version").all()).toEqual([
      { version: 1, name: "001-initial.sql" },
      { version: 2, name: "002-result-snapshots-and-outcomes.sql" },
      { version: 3, name: "003-search-job-recovery.sql" },
      { version: 4, name: "004-trending-discovery-snapshots.sql" },
      { version: 5, name: "005-trending-snapshot-format.sql" },
      { version: 6, name: "006-video-analyses.sql" },
    ]);
    expect(database.pragma("table_info(search_job_results)")).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "snapshot_likes" }),
      expect.objectContaining({ name: "match_type" }),
      expect.objectContaining({ name: "matched_terms_json" }),
    ]));
    expect(database.pragma("table_info(search_jobs)")).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "terminal_reason" }),
    ]));
    expect(database.pragma("table_info(search_job_recovery)")).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "job_id" }),
      expect.objectContaining({ name: "current_platform" }),
      expect.objectContaining({ name: "resume_cursor_json" }),
      expect.objectContaining({ name: "completed_platforms_json" }),
      expect.objectContaining({ name: "platform_states_json" }),
      expect.objectContaining({ name: "stop_reason" }),
      expect.objectContaining({ name: "sanitized_page_url" }),
      expect.objectContaining({ name: "selector_diagnostic" }),
      expect.objectContaining({ name: "resumable" }),
    ]));
    expect(database.pragma("table_info(trending_discovery_snapshots)")).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "request_key" }),
      expect.objectContaining({ name: "request_json" }),
      expect.objectContaining({ name: "snapshot_json" }),
      expect.objectContaining({ name: "captured_at" }),
      expect.objectContaining({ name: "format_version" }),
    ]));
    database.close();
  });

  it("baselines an accepted 001 database and applies 002 exactly once", () => {
    const filePath = databasePath("upgrade-migrations");
    const legacy = new Database(filePath);
    legacy.exec(readFileSync(join(__dirname, "migrations", "001-initial.sql"), "utf8"));
    legacy.close();

    const upgraded = openDatabase(filePath);
    const firstApplied = upgraded.prepare("SELECT version, name, applied_at FROM schema_migrations ORDER BY version").all();
    upgraded.close();

    const reopened = openDatabase(filePath);
    expect(reopened.prepare("SELECT version, name, applied_at FROM schema_migrations ORDER BY version").all()).toEqual(firstApplied);
    expect(firstApplied).toEqual([
      { version: 1, name: "001-initial.sql", applied_at: expect.any(String) },
      { version: 2, name: "002-result-snapshots-and-outcomes.sql", applied_at: expect.any(String) },
      { version: 3, name: "003-search-job-recovery.sql", applied_at: expect.any(String) },
      { version: 4, name: "004-trending-discovery-snapshots.sql", applied_at: expect.any(String) },
      { version: 5, name: "005-trending-snapshot-format.sql", applied_at: expect.any(String) },
      { version: 6, name: "006-video-analyses.sql", applied_at: expect.any(String) },
    ]);
    reopened.close();
  });

  it("repairs the exact pre-release 001 schema that is missing only search_job_results", () => {
    const filePath = databasePath("repair-pre-release-migrations");
    const legacy = new Database(filePath);
    legacy.exec(readFileSync(join(__dirname, "migrations", "001-initial.sql"), "utf8"));
    legacy.exec("DROP TABLE search_job_results");
    legacy.prepare(`
      INSERT INTO search_jobs (
        id, query, hashtags_json, filters_json, platforms_json, status,
        scanned_count, matched_count, created_at, completed_at
      ) VALUES (?, ?, '[]', '{}', '[\"douyin\"]', 'completed', 3, 1, ?, ?)
    `).run("00000000-0000-4000-8000-000000000001", "保留的旧搜索", "2026-08-16T00:00:00.000Z", "2026-08-16T00:01:00.000Z");
    legacy.close();

    const upgraded = openDatabase(filePath);
    expect(upgraded.prepare("SELECT query, scanned_count, matched_count FROM search_jobs").all()).toEqual([
      { query: "保留的旧搜索", scanned_count: 3, matched_count: 1 },
    ]);
    expect(upgraded.prepare("SELECT version FROM schema_migrations ORDER BY version").all()).toEqual([
      { version: 1 }, { version: 2 }, { version: 3 }, { version: 4 }, { version: 5 }, { version: 6 },
    ]);
    expect(upgraded.pragma("table_info(search_job_results)")).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "video_id" }),
      expect.objectContaining({ name: "snapshot_likes" }),
      expect.objectContaining({ name: "match_type" }),
    ]));
    upgraded.close();
  });

  it("still rejects other partial unversioned schemas", () => {
    const filePath = databasePath("reject-unknown-partial-migrations");
    const legacy = new Database(filePath);
    legacy.exec(readFileSync(join(__dirname, "migrations", "001-initial.sql"), "utf8"));
    legacy.exec("DROP TABLE exports");
    legacy.close();

    expect(() => openDatabase(filePath)).toThrow("Cannot baseline a partial unversioned database schema");
  });
});
