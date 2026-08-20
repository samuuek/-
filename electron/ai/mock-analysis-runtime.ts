import type { ModelGenerationRequest, ModelGenerationResult } from "./model-runtime";

const response = JSON.stringify({
  summary: "这条内容以明确痛点和可执行表达模板吸引目标用户。", audience: ["职场新人"], contentType: "口播教程",
  hook: "先指出常见但低效的做法", structure: [
    { section: "痛点开场", purpose: "快速建立共鸣", evidence: null },
    { section: "方法展开", purpose: "给出可执行步骤", evidence: null },
    { section: "行动收束", purpose: "提醒收藏实践", evidence: null },
  ], emotions: ["共鸣", "获得感"], painPoints: ["表达不清", "无效加班"], benefits: ["可直接复用的表达模板"],
  callToAction: "收藏后在下一次沟通中使用", script: "识别文本中的原始内容", viralFactors: ["具体痛点", "低门槛方法", "清晰数字结构"],
  reusableFormula: "痛点反问 + 三步方法 + 使用场景 + 收藏提醒",
});

function delay(signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, 2_000);
    const abort = () => { clearTimeout(timer); reject(new DOMException("cancelled", "AbortError")); };
    if (signal?.aborted) abort(); else signal?.addEventListener("abort", abort, { once: true });
  });
}

export class MockAnalysisRuntime {
  configuration() { return { endpoint: "mock://local-analysis", selectedModel: "radar-e2e-model", storageDirectory: "mock" }; }
  async status() { return { state: "ready" as const, selectedModel: "radar-e2e-model" }; }
  async listModels() { return [{ name: "radar-e2e-model", estimatedSizeBytes: 0, modifiedAt: null }]; }
  async generate(request: ModelGenerationRequest, signal?: AbortSignal): Promise<ModelGenerationResult> {
    await delay(signal);
    return { model: request.model, response };
  }
}
