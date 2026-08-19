import type Database from "better-sqlite3";
import { z } from "zod";

import type { ExportHistoryEntry } from "../export/export-service";

const countsSchema = z.object({
  results: z.number().int().nonnegative(),
  analyses: z.number().int().nonnegative(),
  trendingTopics: z.number().int().nonnegative(),
  trendingVideos: z.number().int().nonnegative(),
}).strict();
const scopeMetadataSchema = z.object({ scope: z.enum(["current-filter", "selected-only"]), counts: countsSchema }).strict();
const entrySchema = z.object({
  id: z.string().uuid(), path: z.string().min(1).max(32_767), scope: z.enum(["current-filter", "selected-only"]),
  counts: countsSchema, recordCount: z.number().int().nonnegative(), generatedAt: z.string().datetime(),
}).strict().superRefine((entry, context) => {
  if (entry.recordCount !== entry.counts.results) context.addIssue({ code: "custom", path: ["recordCount"], message: "Record count must match result count" });
});

export class ExportRepository {
  constructor(private readonly database: Database.Database) {}

  add(value: ExportHistoryEntry): void {
    const entry = entrySchema.parse(value);
    this.database.prepare("INSERT INTO exports (id, scope_json, file_path, record_count, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(entry.id, JSON.stringify({ scope: entry.scope, counts: entry.counts }), entry.path, entry.recordCount, entry.generatedAt);
  }

  list(): ExportHistoryEntry[] {
    const rows = this.database.prepare("SELECT id, scope_json, file_path, record_count, created_at FROM exports ORDER BY created_at DESC, rowid DESC").all() as Array<{
      id: string; scope_json: string; file_path: string; record_count: number; created_at: string;
    }>;
    return rows.map((row) => {
      const metadata = scopeMetadataSchema.parse(JSON.parse(row.scope_json));
      return entrySchema.parse({
        id: row.id, path: row.file_path, scope: metadata.scope, counts: metadata.counts,
        recordCount: row.record_count, generatedAt: row.created_at,
      }) as ExportHistoryEntry;
    });
  }
}
