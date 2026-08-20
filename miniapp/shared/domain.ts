import { z } from "zod";

const httpsUrlSchema = z
  .string()
  .url()
  .refine((value) => value.startsWith("https://"), {
    message: "Expected an HTTPS URL"
  });

const trimmedString = () => z.string().transform((value) => value.trim());
const nonEmptyTrimmedString = (maxLength: number) =>
  trimmedString().pipe(z.string().min(1).max(maxLength));
const isoDatetimeSchema = z.string().datetime({ offset: true });
const nonNegativeInteger = z.number().int().min(0);

export const dataModeSchema = z.enum(["fixture", "douyin-official"]);

export const normalizedVideoMetricsSchema = z
  .strictObject({
    likeCount: nonNegativeInteger.optional(),
    commentCount: nonNegativeInteger.optional(),
    collectCount: nonNegativeInteger.optional(),
    shareCount: nonNegativeInteger.optional(),
    viewCount: nonNegativeInteger.optional()
  })
  .default({});

export const normalizedVideoSchema = z.strictObject({
  platform: z.enum(["douyin"]),
  contentId: nonEmptyTrimmedString(200),
  title: nonEmptyTrimmedString(200),
  authorName: nonEmptyTrimmedString(120),
  coverUrl: httpsUrlSchema,
  officialUrl: httpsUrlSchema,
  publishedAt: isoDatetimeSchema,
  metrics: normalizedVideoMetricsSchema,
  dataMode: dataModeSchema
});

export const favoriteSchema = normalizedVideoSchema.extend({
  id: nonEmptyTrimmedString(200),
  savedAt: isoDatetimeSchema
});

export const accountStatusSchema = z.strictObject({
  authenticated: z.boolean(),
  allowed: z.boolean(),
  requestState: z.enum(["not_requested", "pending", "approved"]),
  requestCode: nonEmptyTrimmedString(64).optional(),
  dataMode: dataModeSchema
});

export const searchPageSchema = z.strictObject({
  items: z.array(normalizedVideoSchema),
  page: z.number().int().min(1),
  hasMore: z.boolean(),
  dataMode: dataModeSchema
});

export const favoritesPageSchema = z.strictObject({
  items: z.array(favoriteSchema),
  page: z.number().int().min(1),
  hasMore: z.boolean()
});

export const cloudErrorCodeSchema = z.enum([
  "ACCESS_DENIED",
  "INVALID_REQUEST",
  "NOT_FOUND",
  "RATE_LIMITED",
  "SERVICE_UNAVAILABLE"
]);

export type DataMode = z.infer<typeof dataModeSchema>;
export type NormalizedVideo = z.infer<typeof normalizedVideoSchema>;
export type Favorite = z.infer<typeof favoriteSchema>;
export type AccountStatus = z.infer<typeof accountStatusSchema>;
