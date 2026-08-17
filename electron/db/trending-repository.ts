import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";

import type { TrendingRequest } from "../../src/domain/trending";
import {
  LEGACY_TRENDING_RANKING_VERSION,
  legacyTrendingSnapshotSchema,
  newTrendingSnapshotSchema,
  parseTrendingRequest,
  trendingWindowHours,
  trendingSnapshotSchema,
  type NewTrendingSnapshot,
  type TrendingSnapshot,
} from "../../src/services/trending-service";

interface SnapshotRow {
  snapshot_json: string;
  format_version: number;
}

function restoreSnapshot(row: SnapshotRow): TrendingSnapshot {
  const parsed = JSON.parse(row.snapshot_json) as unknown;
  if (row.format_version === 2) return trendingSnapshotSchema.parse(parsed) as TrendingSnapshot;
  if (row.format_version !== 1) throw new Error("Unsupported trending snapshot format");
  const legacy = legacyTrendingSnapshotSchema.parse(parsed);
  return trendingSnapshotSchema.parse({
    ...legacy,
    algorithmVersion: LEGACY_TRENDING_RANKING_VERSION,
    candidateInputs: legacy.videos.map((video) => {
      const { videoKey: _videoKey, rank: _rank, likeFollowerRatio: _likeFollowerRatio, freshness: _freshness, normalizedMetrics: _normalizedMetrics, heatScore: _heatScore, completeness: _completeness, ...record } = video;
      return { ...record, windowHours: trendingWindowHours(legacy.request) };
    }),
  }) as TrendingSnapshot;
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
        id, request_key, request_json, snapshot_json, status, captured_at, format_version
      ) VALUES (?, ?, ?, ?, ?, ?, 2)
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
      SELECT snapshot_json, format_version
      FROM trending_discovery_snapshots
      WHERE request_key = ?
      ORDER BY captured_at DESC, rowid DESC
      LIMIT 1
    `).get(requestKey(request)) as SnapshotRow | undefined;
    if (row === undefined) return null;
    return restoreSnapshot(row);
  }

  getMostRecent(): TrendingSnapshot | null {
    const row = this.database.prepare(`
      SELECT snapshot_json, format_version
      FROM trending_discovery_snapshots
      ORDER BY captured_at DESC, rowid DESC
      LIMIT 1
    `).get() as SnapshotRow | undefined;
    return row === undefined ? null : restoreSnapshot(row);
  }
}
