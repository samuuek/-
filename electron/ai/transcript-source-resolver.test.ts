import { describe, expect, it, vi } from "vitest";
import { TranscriptSourceResolverImpl } from "./transcript-source-resolver";
import { qualifyingVideo } from "../../tests/fixtures/videos";

describe("TranscriptSourceResolverImpl", () => {
  it("reads only visible public page evidence and closes its page", async () => {
    const page = { goto: vi.fn(async () => undefined), evaluate: vi.fn(async () => ({ caption: "可见字幕", body: "可见公开正文" })), close: vi.fn(async () => undefined) };
    const resolver = new TranscriptSourceResolverImpl({ sessionManager: { getContext: vi.fn(async () => ({ close: async () => undefined, openLoginPage: async () => undefined, newPage: async () => page as never })) } });
    const source = await resolver.resolve(qualifyingVideo, new AbortController().signal);
    expect(page.goto).toHaveBeenCalledWith(qualifyingVideo.canonicalUrl, expect.objectContaining({ waitUntil: "domcontentloaded" }));
    expect(source).toMatchObject({ visibleCaption: "可见字幕", body: "可见公开正文", playback: "unavailable", localAudioOptIn: false });
    expect(page.close).toHaveBeenCalledOnce();
  });

  it("fails closed to metadata-only for unavailable sessions and rejects cross-platform URLs", async () => {
    const resolver = new TranscriptSourceResolverImpl({ sessionManager: { getContext: vi.fn(async () => null) } });
    await expect(resolver.resolve(qualifyingVideo, new AbortController().signal)).resolves.toMatchObject({ visibleCaption: null, playback: "unavailable", localAudioOptIn: false });
    await expect(resolver.resolve({ ...qualifyingVideo, canonicalUrl: "https://evil.example/video/1" }, new AbortController().signal)).rejects.toThrow("unsafe-video-url");
  });
});
