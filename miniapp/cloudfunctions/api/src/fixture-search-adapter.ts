import { searchPageSchema } from "../../../shared/domain.js";
import { SYNTHETIC_FIXTURE_VIDEOS } from "../../../tests/fixtures/videos.js";

import { normalizeSearchText, type SearchAdapter, type SearchAdapterRequest } from "./search-adapter.js";

export class FixtureSearchAdapter implements SearchAdapter {
  async search(input: SearchAdapterRequest) {
    const normalizedKeyword = normalizeSearchText(input.keyword);
    const matchingItems = SYNTHETIC_FIXTURE_VIDEOS.filter((video) =>
      normalizeSearchText(`${video.title} ${video.authorName}`).includes(normalizedKeyword)
    );
    const startIndex = (input.page - 1) * input.pageSize;
    const items = matchingItems.slice(startIndex, startIndex + input.pageSize);

    return searchPageSchema.parse({
      items,
      page: input.page,
      hasMore: startIndex + input.pageSize < matchingItems.length,
      dataMode: "fixture"
    });
  }
}
