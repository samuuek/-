import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { openDatabase } from "./database";
import { ExportRepository } from "./export-repository";

describe("ExportRepository", () => {
  const resources: Array<{ db: ReturnType<typeof openDatabase>; dir: string }> = [];
  afterEach(() => resources.splice(0).forEach(({ db, dir }) => { db.close(); rmSync(dir, { recursive: true, force: true }); }));

  it("persists and restores only the export history allowlist", () => {
    const dir = mkdtempSync(join(tmpdir(), "radar-export-history-"));
    const db = openDatabase(join(dir, "radar.sqlite"));
    resources.push({ db, dir });
    const repository = new ExportRepository(db);
    repository.add({
      id: "00000000-0000-4000-8000-000000000001",
      path: "C:\\Exports\\雷达.xlsx",
      scope: "selected-only",
      counts: { results: 2, analyses: 1, trendingTopics: 5, trendingVideos: 5 },
      recordCount: 2,
      generatedAt: "2026-08-17T08:00:00.000Z",
    });

    expect(repository.list()).toEqual([expect.objectContaining({ path: "C:\\Exports\\雷达.xlsx", recordCount: 2 })]);
    const stored = db.prepare("SELECT scope_json FROM exports").get() as { scope_json: string };
    expect(JSON.parse(stored.scope_json)).toEqual({
      scope: "selected-only",
      counts: { results: 2, analyses: 1, trendingTopics: 5, trendingVideos: 5 },
    });
    expect(stored.scope_json).not.toMatch(/prompt|transcript|partial/i);
  });

  it("orders same-millisecond history deterministically and rejects malformed persisted metadata", () => {
    const dir = mkdtempSync(join(tmpdir(), "radar-export-history-"));
    const db = openDatabase(join(dir, "radar.sqlite"));
    resources.push({ db, dir });
    const repository = new ExportRepository(db);
    const base = { path: "C:\\a.xlsx", scope: "current-filter" as const, counts: { results: 1, analyses: 0, trendingTopics: 0, trendingVideos: 0 }, recordCount: 1, generatedAt: "2026-08-17T08:00:00.000Z" };
    repository.add({ ...base, id: "00000000-0000-4000-8000-000000000001" });
    repository.add({ ...base, id: "00000000-0000-4000-8000-000000000002", path: "C:\\b.xlsx" });
    expect(repository.list().map((entry) => entry.path)).toEqual(["C:\\b.xlsx", "C:\\a.xlsx"]);
    db.prepare("UPDATE exports SET scope_json = ? WHERE id = ?").run('{"scope":"current-filter","prompt":"secret"}', "00000000-0000-4000-8000-000000000002");
    expect(() => repository.list()).toThrow();
  });
});
