import type { NormalizedVideo } from "../../shared/domain.js";

type NavigableVideo = Pick<NormalizedVideo, "officialUrl"> & {
  dataMode: string;
};

/** Side-effect-free validation shared by pages and components. */
export function isOfficialContentUrl(video: NavigableVideo): boolean {
  if (video.dataMode !== "douyin-official") {
    return false;
  }

  try {
    const url = new URL(video.officialUrl);
    return url.protocol === "https:" && (
      url.hostname === "douyin.com" ||
      url.hostname.endsWith(".douyin.com") ||
      url.hostname === "iesdouyin.com" ||
      url.hostname.endsWith(".iesdouyin.com")
    );
  } catch {
    return false;
  }
}
