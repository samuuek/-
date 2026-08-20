import type { NormalizedVideo } from "../../../shared/domain.js";

type VideoCardInstance = {
  data: {
    video: Pick<NormalizedVideo, "contentId" | "officialUrl"> | null;
    canOpenOfficialUrl: boolean;
  };
  triggerEvent(name: "favorite" | "official", detail: object): void;
};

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
