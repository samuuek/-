import type { NormalizedVideo } from "../../shared/domain.js";

export const SEARCH_FIXTURE_VERSION = "2026-08-20";

function createFixtureVideo(input: {
  sequence: string;
  title: string;
  authorName: string;
  publishedAt: string;
  metrics: NormalizedVideo["metrics"];
}) {
  return {
    platform: "douyin",
    contentId: `synthetic-fixture-v${SEARCH_FIXTURE_VERSION}-${input.sequence}`,
    title: input.title,
    authorName: input.authorName,
    coverUrl: `https://synthetic-fixture.example/covers/${input.sequence}.jpg`,
    officialUrl: `https://synthetic-fixture.example/videos/${input.sequence}`,
    publishedAt: input.publishedAt,
    metrics: input.metrics,
    dataMode: "fixture"
  } satisfies NormalizedVideo;
}

export const SYNTHETIC_FIXTURE_VIDEOS: NormalizedVideo[] = [
  createFixtureVideo({
    sequence: "001",
    title: "SYNTHETIC FIXTURE AI 穿搭 Capsule 01",
    authorName: "Synthetic Stylist Alpha",
    publishedAt: "2026-08-20T00:00:01.000Z",
    metrics: { likeCount: 101, commentCount: 11, shareCount: 4, viewCount: 800 }
  }),
  createFixtureVideo({
    sequence: "002",
    title: "SYNTHETIC FIXTURE AI 穿搭 Capsule 02",
    authorName: "Synthetic Stylist Beta",
    publishedAt: "2026-08-20T00:00:02.000Z",
    metrics: { likeCount: 102, commentCount: 12, shareCount: 4, viewCount: 820 }
  }),
  createFixtureVideo({
    sequence: "003",
    title: "SYNTHETIC FIXTURE AI 穿搭 Capsule 03",
    authorName: "Synthetic Stylist Gamma",
    publishedAt: "2026-08-20T00:00:03.000Z",
    metrics: { likeCount: 103, commentCount: 13, shareCount: 5, viewCount: 840 }
  }),
  createFixtureVideo({
    sequence: "004",
    title: "SYNTHETIC FIXTURE AI 穿搭 Capsule 04",
    authorName: "Synthetic Stylist Delta",
    publishedAt: "2026-08-20T00:00:04.000Z",
    metrics: { likeCount: 104, commentCount: 14, shareCount: 5, viewCount: 860 }
  }),
  createFixtureVideo({
    sequence: "005",
    title: "SYNTHETIC FIXTURE AI 穿搭 Capsule 05",
    authorName: "Synthetic Stylist Epsilon",
    publishedAt: "2026-08-20T00:00:05.000Z",
    metrics: { likeCount: 105, commentCount: 15, shareCount: 6, viewCount: 880 }
  }),
  createFixtureVideo({
    sequence: "006",
    title: "SYNTHETIC FIXTURE AI 穿搭 Capsule 06",
    authorName: "Synthetic Stylist Zeta",
    publishedAt: "2026-08-20T00:00:06.000Z",
    metrics: { likeCount: 106, commentCount: 16, shareCount: 6, viewCount: 900 }
  }),
  createFixtureVideo({
    sequence: "007",
    title: "SYNTHETIC FIXTURE AI 穿搭 Capsule 07",
    authorName: "Synthetic Stylist Eta",
    publishedAt: "2026-08-20T00:00:07.000Z",
    metrics: { likeCount: 107, commentCount: 17, shareCount: 7, viewCount: 920 }
  }),
  createFixtureVideo({
    sequence: "008",
    title: "SYNTHETIC FIXTURE AI 穿搭 Capsule 08",
    authorName: "Synthetic Stylist Theta",
    publishedAt: "2026-08-20T00:00:08.000Z",
    metrics: { likeCount: 108, commentCount: 18, shareCount: 7, viewCount: 940 }
  }),
  createFixtureVideo({
    sequence: "009",
    title: "SYNTHETIC FIXTURE AI 穿搭 Capsule 09",
    authorName: "Synthetic Stylist Iota",
    publishedAt: "2026-08-20T00:00:09.000Z",
    metrics: { likeCount: 109, commentCount: 19, shareCount: 8, viewCount: 960 }
  }),
  createFixtureVideo({
    sequence: "010",
    title: "SYNTHETIC FIXTURE AI 穿搭 Capsule 10",
    authorName: "Synthetic Stylist Kappa",
    publishedAt: "2026-08-20T00:00:10.000Z",
    metrics: { likeCount: 110, commentCount: 20, shareCount: 8, viewCount: 980 }
  }),
  createFixtureVideo({
    sequence: "011",
    title: "SYNTHETIC FIXTURE AI 穿搭 Capsule 11",
    authorName: "Synthetic Stylist Lambda",
    publishedAt: "2026-08-20T00:00:11.000Z",
    metrics: { likeCount: 111, commentCount: 21, shareCount: 9, viewCount: 1_000 }
  }),
  createFixtureVideo({
    sequence: "012",
    title: "SYNTHETIC FIXTURE AI 穿搭 Capsule 12",
    authorName: "Synthetic Stylist Mu",
    publishedAt: "2026-08-20T00:00:12.000Z",
    metrics: { likeCount: 112, commentCount: 22, shareCount: 9, viewCount: 1_020 }
  }),
  createFixtureVideo({
    sequence: "013",
    title: "SYNTHETIC FIXTURE Travel Packing Grid 01",
    authorName: "Synthetic Voyager Alpha",
    publishedAt: "2026-08-20T00:01:01.000Z",
    metrics: { likeCount: 51, commentCount: 6, collectCount: 2, viewCount: 410 }
  }),
  createFixtureVideo({
    sequence: "014",
    title: "SYNTHETIC FIXTURE Travel Packing Grid 02",
    authorName: "Synthetic Voyager Beta",
    publishedAt: "2026-08-20T00:01:02.000Z",
    metrics: { likeCount: 52, commentCount: 6, collectCount: 2, viewCount: 420 }
  }),
  createFixtureVideo({
    sequence: "015",
    title: "SYNTHETIC FIXTURE Home Studio Lighting 01",
    authorName: "Synthetic Maker Alpha",
    publishedAt: "2026-08-20T00:01:03.000Z",
    metrics: { likeCount: 53, commentCount: 7, collectCount: 3, viewCount: 430 }
  }),
  createFixtureVideo({
    sequence: "016",
    title: "SYNTHETIC FIXTURE Home Studio Lighting 02",
    authorName: "Synthetic Maker Beta",
    publishedAt: "2026-08-20T00:01:04.000Z",
    metrics: { likeCount: 54, commentCount: 7, collectCount: 3, viewCount: 440 }
  }),
  createFixtureVideo({
    sequence: "017",
    title: "SYNTHETIC FIXTURE Product Flatlay Color Study 01",
    authorName: "Synthetic Palette Alpha",
    publishedAt: "2026-08-20T00:01:05.000Z",
    metrics: { likeCount: 55, commentCount: 8, collectCount: 3, viewCount: 450 }
  }),
  createFixtureVideo({
    sequence: "018",
    title: "SYNTHETIC FIXTURE Product Flatlay Color Study 02",
    authorName: "Synthetic Palette Beta",
    publishedAt: "2026-08-20T00:01:06.000Z",
    metrics: { likeCount: 56, commentCount: 8, collectCount: 3, viewCount: 460 }
  }),
  createFixtureVideo({
    sequence: "019",
    title: "SYNTHETIC FIXTURE Morning Routine Reset 01",
    authorName: "Synthetic Habit Alpha",
    publishedAt: "2026-08-20T00:01:07.000Z",
    metrics: { likeCount: 57, commentCount: 9, collectCount: 4, viewCount: 470 }
  }),
  createFixtureVideo({
    sequence: "020",
    title: "SYNTHETIC FIXTURE Morning Routine Reset 02",
    authorName: "Synthetic Habit Beta",
    publishedAt: "2026-08-20T00:01:08.000Z",
    metrics: { likeCount: 58, commentCount: 9, collectCount: 4, viewCount: 480 }
  }),
  createFixtureVideo({
    sequence: "021",
    title: "SYNTHETIC FIXTURE Cafe Menu Layout 01",
    authorName: "Synthetic Menu Alpha",
    publishedAt: "2026-08-20T00:01:09.000Z",
    metrics: { likeCount: 59, commentCount: 10, collectCount: 4, viewCount: 490 }
  }),
  createFixtureVideo({
    sequence: "022",
    title: "SYNTHETIC FIXTURE Cafe Menu Layout 02",
    authorName: "Synthetic Menu Beta",
    publishedAt: "2026-08-20T00:01:10.000Z",
    metrics: { likeCount: 60, commentCount: 10, collectCount: 4, viewCount: 500 }
  }),
  createFixtureVideo({
    sequence: "023",
    title: "SYNTHETIC FIXTURE Desk Reset Workflow 01",
    authorName: "Synthetic Focus Alpha",
    publishedAt: "2026-08-20T00:01:11.000Z",
    metrics: { likeCount: 61, commentCount: 11, collectCount: 5, viewCount: 510 }
  }),
  createFixtureVideo({
    sequence: "024",
    title: "SYNTHETIC FIXTURE Desk Reset Workflow 02",
    authorName: "Synthetic Focus Beta",
    publishedAt: "2026-08-20T00:01:12.000Z",
    metrics: { likeCount: 62, commentCount: 11, collectCount: 5, viewCount: 520 }
  })
];
