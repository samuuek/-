import type { TranscriptSourceResolver } from "../../src/services/analysis-service";
import { TranscriptService } from "./transcript-service";

export function createMockTranscriptSourceResolver(): TranscriptSourceResolver {
  const caption = new TranscriptService({ allowLocalAudio: false });
  const asr = new TranscriptService({
    allowLocalAudio: true,
    mediaProvider: { acquire: async () => undefined },
    asr: { transcribe: async () => ({ text: "这是由本地语音识别得到的公开视频内容", language: "zh" }) },
  });
  const metadata = new TranscriptService({ allowLocalAudio: false });
  return {
    async resolve(video, signal, options = { allowLocalAudio: false }) {
      if (signal.aborted) throw new DOMException("cancelled", "AbortError");
      const index = Number(video.platformVideoId?.match(/(\d+)$/)?.[1] ?? 3);
      if (index % 3 === 1) return { visibleCaption: "这是页面上公开可见的字幕内容", body: video.body, playback: "unavailable", localAudioOptIn: false, transcriptService: caption };
      if (index % 3 === 2 && options.allowLocalAudio) return { visibleCaption: null, body: null, playback: "normal", localAudioOptIn: true, transcriptService: asr };
      return { visibleCaption: null, body: null, playback: "unavailable", localAudioOptIn: false, transcriptService: metadata };
    },
  };
}
