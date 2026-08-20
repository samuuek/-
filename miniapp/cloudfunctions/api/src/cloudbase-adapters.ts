import { createHash, randomUUID } from "node:crypto";

import { favoriteSchema } from "../../../shared/domain.js";

import { parseHashedUserId, type HashedUserId } from "./identity.js";
import type {
  AccessRequestRecord,
  FavoriteRecord,
  FinishedSearchReservation,
  SearchEventRecord,
  SearchReservation,
  SearchReservationOutcome,
  SecurityLogRecord
} from "./repositories.js";

type DatabaseDocument = Record<string, unknown>;

type CloudBaseQuery = {
  orderBy(field: string, direction: "asc" | "desc"): CloudBaseQuery;
  skip(count: number): CloudBaseQuery;
  limit(count: number): CloudBaseQuery;
  get(): Promise<{ data: unknown }>;
  remove(): Promise<unknown>;
};

export type CloudBaseCollection = {
    doc(id: string): {
      get(): Promise<{ data: unknown }>;
      set(input: { data: DatabaseDocument }): Promise<unknown>;
      remove(): Promise<unknown>;
    };
    where(query: DatabaseDocument): CloudBaseQuery;
    add(input: { data: DatabaseDocument }): Promise<unknown>;
};

export type CloudBaseTransaction = {
  collection(name: string): CloudBaseCollection;
};

export type CloudBaseDatabase = CloudBaseTransaction & {
  runTransaction<T>(callback: (transaction: CloudBaseTransaction) => Promise<T>): Promise<T>;
};

type Clock = { now(): Date };

const ACCESS_REQUESTS = "access_requests";
const ALLOWED_USERS = "allowed_users";
const FAVORITES = "favorites";
const SEARCH_EVENTS = "search_events";
const RATE_STATES = "search_rate_states";
const SERVICE_CONFIG = "service_config";
const SECURITY_LOGS = "security_logs";
const TWO_SECONDS_MS = 2_000;
const ONE_HOUR_MS = 3_600_000;
const MAX_RESERVATIONS = 30;

export function createCloudBaseRepositories(dependencies: { database: CloudBaseDatabase; clock?: Clock }) {
  const clock = dependencies.clock ?? { now: () => new Date() };
  const { database } = dependencies;

  return {
    allowedUsers: {
      async has(userId: HashedUserId) {
        const document = await getById(database, ALLOWED_USERS, userId);
        if (!document) return false;
        if (document.userId !== userId || Object.keys(stripId(document)).some((key) => key !== "userId")) {
          throw new Error("Invalid allowed user record");
        }
        return true;
      }
    },
    accessRequests: {
      async findByUserId(userId: HashedUserId) {
        const document = await getById(database, ACCESS_REQUESTS, userId);
        return document ? parseAccessRequest(document, userId) : null;
      },
      async createPending(input: AccessRequestRecord) {
        return database.runTransaction(async (transaction) => {
          const existing = await getById(transaction, ACCESS_REQUESTS, input.userId);
          if (existing) return parseAccessRequest(existing, input.userId);
          await transaction.collection(ACCESS_REQUESTS).doc(input.userId).set({ data: { ...input } });
          return input;
        });
      }
    },
    searchEvents: {
      async save(input: SearchEventRecord) {
        const createdAt = new Date(input.createdAt);
        if (Number.isNaN(createdAt.getTime())) throw new Error("Invalid search event timestamp");
        await database.collection(SEARCH_EVENTS).add({ data: { ...input, createdAt } });
        return input;
      },
      async clearByUserId(userId: HashedUserId) {
        await database.collection(SEARCH_EVENTS).where({ userId }).remove();
      }
    },
    serviceConfig: {
      async getRuntime() {
        const document = await getById(database, SERVICE_CONFIG, "runtime");
        if (!document) throw new Error("Missing runtime service configuration");
        return parseRuntimeConfig(document);
      }
    },
    securityLogs: {
      async save(input: SecurityLogRecord) {
        if (!(input.createdAt instanceof Date) || Number.isNaN(input.createdAt.getTime())) {
          throw new Error("Invalid security log timestamp");
        }
        await database.collection(SECURITY_LOGS).add({ data: { ...input } });
      }
    },
    rateLimits: {
      async tryStart(input: { userId: HashedUserId }) {
        return database.runTransaction(async (transaction) => {
          const now = clock.now();
          const state = await readRateState(transaction, input.userId);
          const reservations = state.reservations.filter((reservation) => now.getTime() - Date.parse(reservation.startedAt) < ONE_HOUR_MS);

          if (reservations.some((reservation) => now.getTime() - Date.parse(reservation.startedAt) < TWO_SECONDS_MS)) {
            return null;
          }
          if (reservations.length >= MAX_RESERVATIONS) return null;

          const reservation: SearchReservation = {
            id: `${input.userId}:${randomUUID()}`,
            userId: input.userId,
            startedAt: now.toISOString()
          };
          reservations.push(reservation);
          await transaction.collection(RATE_STATES).doc(input.userId).set({
            data: { userId: input.userId, reservations, updatedAt: now }
          });
          return reservation;
        });
      },
      async finish(input: {
        reservationId: string;
        outcome: SearchReservationOutcome;
        resultCount: number;
        durationMs: number;
        dataMode: "fixture";
      }) {
        const userId = reservationUserId(input.reservationId);
        return database.runTransaction(async (transaction) => {
          const state = await readRateState(transaction, userId);
          const index = state.reservations.findIndex((reservation) => reservation.id === input.reservationId);
          if (index < 0) throw new Error("Unknown search reservation");
          const current = state.reservations[index]!;

          if (isFinishedReservation(current)) {
            if (!sameFinish(current, input)) throw new Error("Search reservation already finished");
            return current;
          }

          const finishedAt = clock.now();
          const finished: FinishedSearchReservation = {
            ...current,
            finishedAt: finishedAt.toISOString(),
            outcome: input.outcome,
            resultCount: input.resultCount,
            durationMs: input.durationMs,
            dataMode: "fixture"
          };
          state.reservations[index] = finished;
          await transaction.collection(RATE_STATES).doc(userId).set({
            data: { userId, reservations: state.reservations, updatedAt: finishedAt }
          });
          return finished;
        });
      }
    },
    favorites: {
      async insertOrGet(input: FavoriteRecord) {
        const id = favoriteDocumentId(input);
        try {
          return await database.runTransaction(async (transaction) => {
            const existing = await getById(transaction, FAVORITES, id);
            if (existing) return parseFavorite(existing, input.userId);
            await transaction.collection(FAVORITES).doc(id).set({ data: { ...input } });
            return input;
          });
        } catch {
          const existing = await getById(database, FAVORITES, id);
          if (existing) return parseFavorite(existing, input.userId);
          throw new Error("Favorite persistence unavailable");
        }
      },
      async listPageByUserId(input: { userId: HashedUserId; skip: number; limit: 11 }) {
        const result = await database.collection(FAVORITES)
          .where({ userId: input.userId })
          .orderBy("savedAt", "desc")
          .orderBy("id", "asc")
          .skip(input.skip)
          .limit(input.limit)
          .get();
        return asDocuments(result.data).map((document) => parseFavorite(document, input.userId));
      },
      async removeByUserIdAndVideo(input: { userId: HashedUserId; platform: FavoriteRecord["platform"]; contentId: string }) {
        await database.collection(FAVORITES).doc(favoriteDocumentId(input)).remove();
      },
      async clearByUserId(userId: HashedUserId) {
        await database.collection(FAVORITES).where({ userId }).remove();
      }
    }
  };
}

async function getById(database: CloudBaseTransaction, collection: string, id: string) {
  try {
    const result = await database.collection(collection).doc(id).get();
    return firstDocument(result.data);
  } catch (error) {
    if (isMissingDocument(error)) return null;
    throw error;
  }
}

function firstDocument(value: unknown) {
  const documents = asDocuments(value);
  return documents[0] ?? null;
}

function asDocuments(value: unknown): DatabaseDocument[] {
  if (Array.isArray(value)) return value.filter(isDocument);
  return isDocument(value) ? [value] : [];
}

function isDocument(value: unknown): value is DatabaseDocument {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stripId(document: DatabaseDocument) {
  const { _id: _, ...rest } = document;
  return rest;
}

function parseAccessRequest(document: DatabaseDocument, expectedUserId: HashedUserId): AccessRequestRecord {
  const record = stripId(document);
  if (
    Object.keys(record).length !== 3 ||
    record.userId !== expectedUserId ||
    typeof record.requestCode !== "string" ||
    !/^[A-Z0-9]{12}$/.test(record.requestCode) ||
    record.state !== "pending"
  ) {
    throw new Error("Invalid access request record");
  }
  return { userId: expectedUserId, requestCode: record.requestCode, state: "pending" };
}

function parseFavorite(document: DatabaseDocument, expectedUserId: HashedUserId): FavoriteRecord {
  const record = stripId(document);
  const { userId, ...favorite } = record;
  if (userId !== expectedUserId) throw new Error("Invalid favorite owner");
  const parsed = favoriteSchema.parse(favorite);
  if (typeof document._id !== "string" || document._id !== favoriteDocumentId({ userId: expectedUserId, ...parsed })) {
    throw new Error("Invalid favorite document identity");
  }
  return { userId: expectedUserId, ...parsed };
}

function parseRuntimeConfig(document: DatabaseDocument) {
  const record = stripId(document);
  if (
    Object.keys(record).length !== 3 ||
    record.dataMode !== "fixture" ||
    record.apiVersion !== "v1" ||
    typeof record.searchEnabled !== "boolean"
  ) {
    throw new Error("Invalid runtime service configuration");
  }
  return { dataMode: "fixture" as const, apiVersion: "v1" as const, searchEnabled: record.searchEnabled };
}

async function readRateState(database: CloudBaseTransaction, userId: HashedUserId) {
  const document = await getById(database, RATE_STATES, userId);
  if (!document) return { userId, reservations: [] as Array<SearchReservation | FinishedSearchReservation> };
  const record = stripId(document);
  if (
    record.userId !== userId ||
    !Array.isArray(record.reservations) ||
    !(record.updatedAt instanceof Date) ||
    Number.isNaN(record.updatedAt.getTime()) ||
    Object.keys(record).length !== 3
  ) {
    throw new Error("Invalid search rate state");
  }
  const reservations = record.reservations.map((reservation) => parseReservation(reservation, userId));
  return { userId, reservations, updatedAt: record.updatedAt };
}

function parseReservation(value: unknown, expectedUserId: HashedUserId): SearchReservation | FinishedSearchReservation {
  if (!isDocument(value) || value.userId !== expectedUserId || typeof value.id !== "string" || typeof value.startedAt !== "string") {
    throw new Error("Invalid search reservation");
  }
  if (value.id !== `${expectedUserId}:${value.id.slice(expectedUserId.length + 1)}` || Number.isNaN(Date.parse(value.startedAt))) {
    throw new Error("Invalid search reservation");
  }
  if (!("finishedAt" in value)) return { id: value.id, userId: expectedUserId, startedAt: value.startedAt };
  const { finishedAt, outcome, resultCount, durationMs, dataMode } = value;
  if (
    typeof finishedAt !== "string" ||
    Number.isNaN(Date.parse(finishedAt)) ||
    (outcome !== "succeeded" && outcome !== "failed") ||
    typeof resultCount !== "number" ||
    typeof durationMs !== "number" ||
    !Number.isInteger(resultCount) ||
    !Number.isFinite(durationMs) ||
    dataMode !== "fixture"
  ) {
    throw new Error("Invalid finished search reservation");
  }
  return {
    id: value.id,
    userId: expectedUserId,
    startedAt: value.startedAt,
    finishedAt,
    outcome,
    resultCount,
    durationMs,
    dataMode: "fixture"
  };
}

function isFinishedReservation(value: SearchReservation | FinishedSearchReservation): value is FinishedSearchReservation {
  return "finishedAt" in value;
}

function sameFinish(
  current: FinishedSearchReservation,
  input: { outcome: SearchReservationOutcome; resultCount: number; durationMs: number; dataMode: "fixture" }
) {
  return (
    current.outcome === input.outcome &&
    current.resultCount === input.resultCount &&
    current.durationMs === input.durationMs &&
    current.dataMode === input.dataMode
  );
}

function favoriteDocumentId(input: { userId: HashedUserId; platform: string; contentId: string }) {
  return createHash("sha256").update(`${input.userId}|${input.platform}|${input.contentId}`, "utf8").digest("hex");
}

function reservationUserId(reservationId: string) {
  const userId = reservationId.split(":", 1)[0] ?? "";
  return parseHashedUserId(userId);
}

function isMissingDocument(error: unknown) {
  return error instanceof Error && /not exist|not found|does not exist/i.test(error.message);
}
