import { z } from "zod";

import { searchPageSchema } from "../../../shared/domain.js";

export const SEARCH_PAGE_SIZE = 10;

export type SearchPage = z.infer<typeof searchPageSchema>;

export type SearchAdapterRequest = {
  keyword: string;
  page: number;
  pageSize: number;
};

export interface SearchAdapter {
  search(input: SearchAdapterRequest): Promise<SearchPage>;
}

export function normalizeSearchText(value: string) {
  return value.normalize("NFKC").toLocaleLowerCase("en-US").replace(/\s+/g, " ").trim();
}
