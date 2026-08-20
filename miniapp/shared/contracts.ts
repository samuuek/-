import { z } from "zod";

import {
  accountStatusSchema,
  cloudErrorCodeSchema,
  favoriteSchema,
  favoritesPageSchema,
  normalizedVideoSchema,
  searchPageSchema
} from "./domain.js";

const trimmedKeywordSchema = z
  .string()
  .transform((value) => value.trim())
  .pipe(z.string().min(1).max(50));

const pageSchema = z.number().int().min(1).max(1000);

const accountStatusRequestSchema = z.strictObject({
  operation: z.literal("account/status"),
  payload: z.strictObject({})
});

const searchVideosRequestSchema = z.strictObject({
  operation: z.literal("search/videos"),
  payload: z.strictObject({
    keyword: trimmedKeywordSchema,
    page: pageSchema
  })
});

const favoritesListRequestSchema = z.strictObject({
  operation: z.literal("favorites/list"),
  payload: z.strictObject({
    page: pageSchema
  })
});

const favoritesAddRequestSchema = z.strictObject({
  operation: z.literal("favorites/add"),
  payload: z.strictObject({
    video: normalizedVideoSchema
  })
});

const favoritesRemoveRequestSchema = z.strictObject({
  operation: z.literal("favorites/remove"),
  payload: z.strictObject({
    platform: z.enum(["douyin"]),
    contentId: z.string().trim().min(1).max(200)
  })
});

const clearSearchesRequestSchema = z.strictObject({
  operation: z.literal("privacy/clear-searches"),
  payload: z.strictObject({})
});

const clearFavoritesRequestSchema = z.strictObject({
  operation: z.literal("privacy/clear-favorites"),
  payload: z.strictObject({})
});

export const cloudRequestSchema = z.discriminatedUnion("operation", [
  accountStatusRequestSchema,
  searchVideosRequestSchema,
  favoritesListRequestSchema,
  favoritesAddRequestSchema,
  favoritesRemoveRequestSchema,
  clearSearchesRequestSchema,
  clearFavoritesRequestSchema
]);

const successAckSchema = z.strictObject({
  cleared: z.literal(true)
});

const removeAckSchema = z.strictObject({
  removed: z.literal(true)
});

export const cloudResponseSchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    operation: z.literal("account/status"),
    data: accountStatusSchema
  }),
  z.strictObject({
    ok: z.literal(true),
    operation: z.literal("search/videos"),
    data: searchPageSchema
  }),
  z.strictObject({
    ok: z.literal(true),
    operation: z.literal("favorites/list"),
    data: favoritesPageSchema
  }),
  z.strictObject({
    ok: z.literal(true),
    operation: z.literal("favorites/add"),
    data: favoriteSchema
  }),
  z.strictObject({
    ok: z.literal(true),
    operation: z.literal("favorites/remove"),
    data: removeAckSchema
  }),
  z.strictObject({
    ok: z.literal(true),
    operation: z.literal("privacy/clear-searches"),
    data: successAckSchema
  }),
  z.strictObject({
    ok: z.literal(true),
    operation: z.literal("privacy/clear-favorites"),
    data: successAckSchema
  }),
  z.strictObject({
    ok: z.literal(false),
    error: z.strictObject({
      code: cloudErrorCodeSchema,
      message: z.string().min(1).optional()
    })
  })
]);

export function parseCloudRequest(input: unknown) {
  return cloudRequestSchema.parse(input);
}

export type CloudOperation = z.infer<typeof cloudRequestSchema>["operation"];
export type CloudRequest = z.infer<typeof cloudRequestSchema>;
export type CloudResponse = z.infer<typeof cloudResponseSchema>;
