import type { NormalizedVideo } from "../../../shared/domain.js";

type NavigableVideo = Pick<NormalizedVideo, "officialUrl"> & {
  dataMode: string;
};

type VideoCardInstance = {
  data: {
    video: Pick<NormalizedVideo, "contentId" | "officialUrl"> | null;
    canOpenOfficialUrl: boolean;
  };
  triggerEvent(name: "favorite" | "official", detail: object): void;
};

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

if (typeof Component !== "undefined") {
  Component({
    properties: {
      video: { type: Object, value: null },
      isFavorite: { type: Boolean, value: false },
      canOpenOfficialUrl: { type: Boolean, value: false }
    },
    methods: {
      onFavoriteTap(this: VideoCardInstance) {
        this.triggerEvent("favorite", { contentId: this.data.video?.contentId });
      },
      onOfficialTap(this: VideoCardInstance) {
        if (!this.data.canOpenOfficialUrl) {
          return;
        }

        this.triggerEvent("official", {
          contentId: this.data.video?.contentId,
          officialUrl: this.data.video?.officialUrl
        });
      }
    }
  });
}
