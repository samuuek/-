import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";

import type { TrendingRequest } from "../../src/domain/trending";
import {
  newTrendingSnapshotSchema,
  parseTrendingRequest,
  trendingSnapshotSchema,
  type NewTrendingSnapshot,
  type TrendingSnapshot,
} from "../../src/services/trending-service";

interface SnapshotRow {
  snapshot_json: string;
}

function requestKey(request: TrendingRequest): string {
  return JSON.stringify(request);
}

export class TrendingRepository {
  constructor(private readonly database: Database.Database) {}

  saveSnapshot(input: NewTrendingSnapshot): TrendingSnapshot {
    const normalized = newTrendingSnapshotSchema.parse(input) as NewTrendingSnapshot;
    const snapshot = trendingSnapshotSchema.parse({ ...normalized, id: randomUUID() }) as TrendingSnapshot;
    this.database.prepare(`
      INSERT INTO trending_discovery_snapshots (
        id, request_key, request_json, snapshot_json, status, captured_at
      ) VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      snapshot.id,
      requestKey(snapshot.request),
      JSON.stringify(snapshot.request),
      JSON.stringify(snapshot),
      snapshot.status,
      snapshot.capturedAt,
    );
    return snapshot;
  }

  getLatest(input: unknown): TrendingSnapshot | null {
    const request = parseTrendingRequest(input);
    const row = this.database.prepare(`
      SELECT snapshot_json
      FROM trending_discovery_snapshots
      WHERE request_key = ?
      ORDER BY captured_at DESC, rowid DESC
      LIMIT 1
    `).get(requestKey(request)) as SnapshotRow | undefined;
    if (row === undefined) return null;
    return trendingSnapshotSchema.parse(JSON.parse(row.snapshot_json)) as TrendingSnapshot;
  }
}
