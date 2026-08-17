import { useCallback, useEffect, useRef, useState } from "react";
import type { VideoRecord } from "../../domain/video";
import { videoStableKey } from "../../domain/video";
import type { StoredVideoAnalysis } from "../../../electron/db/video-repository";
import type { AnalysisPhase, AnalysisProgressEvent } from "../../types/radar-api";

interface Props { video: VideoRecord; onBack(): void; backLabel?: string }

type UiPhase = AnalysisPhase | "ready" | "blocked";
const phaseLabel: Record<UiPhase, string> = {
  ready: "准备开始本地拆解", blocked: "另一条视频正在拆解，请稍后再试",
  preparing: "正在准备本地拆解…", transcribing: "正在识别视频内容…", analyzing: "本地模型正在分析…",
  complete: "拆解已完成", failed: "拆解失败，可重新尝试", cancelled: "拆解已取消",
};

function CopyCard({ title, text, children }: { title: string; text: string; children?: React.ReactNode }) {
  return <article className="analysis-card">
    <header><h3>{title}</h3><button type="button" aria-label={`复制${title}`} onClick={() => void navigator.clipboard.writeText(text)}>复制</button></header>
    {children ?? <p>{text || "暂无"}</p>}
  </article>;
}

export function AnalysisPage({ video, onBack, backLabel = "返回" }: Props) {
  const bridge = window.radar?.analysis;
  const videoKey = videoStableKey(video);
  const [phase, setPhase] = useState<UiPhase>("preparing");
  const [taskId, setTaskId] = useState<string | null>(null);
  const [current, setCurrent] = useState<StoredVideoAnalysis | null>(null);
  const [history, setHistory] = useState<StoredVideoAnalysis[]>([]);
  const [allowLocalAudio, setAllowLocalAudio] = useState(false);
  const activeTask = useRef<string | null>(null);
  const pending = useRef(new Map<string, AnalysisProgressEvent>());

  const applyProgress = useCallback((event: AnalysisProgressEvent) => {
    if (event.videoKey !== videoKey) return;
    if (activeTask.current === null) { pending.current.set(event.taskId, event); return; }
    if (event.taskId !== activeTask.current) return;
    setPhase(event.phase);
    if (event.phase === "complete" && event.analysis !== undefined) {
      setCurrent(event.analysis);
      setHistory((items) => [event.analysis!, ...items.filter((item) => item.id !== event.analysis!.id)]);
      setTaskId(null); activeTask.current = null;
    } else if (event.phase === "failed" || event.phase === "cancelled") {
      setTaskId(null); activeTask.current = null;
    }
  }, [videoKey]);

  const start = useCallback(async () => {
    if (bridge === undefined) { setPhase("failed"); return; }
    setPhase("preparing");
    const result = await bridge.start({ videoKey, allowLocalAudio });
    if (result.status === "started" || (result.status === "busy" && result.videoKey === videoKey)) {
      const nextTask = result.status === "started" ? result.taskId : result.activeTaskId;
      activeTask.current = nextTask; setTaskId(nextTask);
      const early = pending.current.get(nextTask); pending.current.clear(); if (early !== undefined) applyProgress(early);
    } else if (result.status === "busy") setPhase("blocked");
    else setPhase("failed");
  }, [allowLocalAudio, applyProgress, bridge, videoKey]);

  const retry = useCallback(async () => {
    if (bridge === undefined || current === null || allowLocalAudio) { await start(); return; }
    setPhase("preparing");
    const result = await bridge.retry(current.id);
    if (result.status === "started" || (result.status === "busy" && result.videoKey === videoKey)) {
      const nextTask = result.status === "started" ? result.taskId : result.activeTaskId;
      activeTask.current = nextTask; setTaskId(nextTask);
      const early = pending.current.get(nextTask); pending.current.clear(); if (early !== undefined) applyProgress(early);
    } else if (result.status === "not-found") await start();
    else setPhase("failed");
  }, [allowLocalAudio, applyProgress, bridge, current, start, videoKey]);

  useEffect(() => {
    if (bridge === undefined) { setPhase("failed"); return; }
    let alive = true; activeTask.current = null; pending.current.clear(); setTaskId(null); setCurrent(null); setHistory([]); setPhase("preparing");
    const remove = bridge.onProgress(applyProgress);
    void (async () => {
      try {
        const status = await bridge.status(); if (!alive) return;
        let preserveActiveState = false;
        if (status.status === "running") {
          if (status.videoKey === videoKey) {
            activeTask.current = status.taskId; setTaskId(status.taskId); setPhase(status.phase); preserveActiveState = true;
            const early = pending.current.get(status.taskId); pending.current.clear(); if (early !== undefined) applyProgress(early);
          } else { setPhase("blocked"); preserveActiveState = true; }
        } else if (status.lastEvent?.videoKey === videoKey) {
          activeTask.current = status.lastEvent.taskId; applyProgress(status.lastEvent); preserveActiveState = true;
        }
        const items = await bridge.history(videoKey); if (!alive) return;
        setHistory(items); setCurrent((value) => value ?? items[0] ?? null);
        if (!preserveActiveState) setPhase(items.length === 0 ? "ready" : "complete");
      } catch { if (alive) setPhase("failed"); }
    })();
    return () => { alive = false; remove(); };
  }, [applyProgress, bridge, videoKey]);

  const analysis = current?.analysis ?? null;
  return <section className="analysis-page" aria-label="视频拆解">
    <button className="secondary-button analysis-back" type="button" onClick={onBack}>{backLabel}</button>
    <article className="analysis-source-card">
      <div><span className="platform-pill">{video.platform === "douyin" ? "抖音" : "小红书"}</span><span>{video.authorName}</span></div>
      <h2>{video.title}</h2>
      <p>{video.body || "暂无公开简介"}</p>
      <a href={video.canonicalUrl} target="_blank" rel="noreferrer">打开原视频</a>
    </article>

    <div className={`analysis-status analysis-status--${phase}`} role="status">
      <strong>{phaseLabel[phase]}</strong>
      <label className="analysis-audio-opt-in"><input type="checkbox" checked={allowLocalAudio} disabled={taskId !== null} onChange={(event) => setAllowLocalAudio(event.target.checked)} />仅本次临时处理声音</label>
      {phase === "ready" && <button type="button" onClick={() => void start()}>开始拆解</button>}
      {taskId !== null && <button type="button" onClick={() => void bridge?.cancel(taskId)}>取消拆解</button>}
      {(phase === "cancelled" || phase === "failed") && <button type="button" onClick={() => void retry()}>重新拆解</button>}
      {phase === "complete" && analysis !== null && <button type="button" onClick={() => void retry()}>重新拆解</button>}
    </div>

    {analysis !== null && <>
      <section className="analysis-evidence" aria-labelledby="analysis-source-text"><div><p>视频证据</p><h3 id="analysis-source-text">识别文本</h3></div>
        <span>{analysis.sourceText.mode === "caption" ? "页面字幕" : analysis.sourceText.mode === "asr" ? "本地语音识别" : "仅元数据"}</span>
        <p>{analysis.sourceText.text ?? "未获得完整脚本。本次仅依据标题、简介、话题和互动数据进行基础拆解。"}</p>
      </section>
      {analysis.completeness === "basic" && <p className="analysis-warning" role="note">未获得完整脚本，以下为基础分析，请勿视为原视频逐字稿。</p>}
      {analysis.warnings.includes("local-asr-unavailable") && <p className="analysis-warning" role="note">本地语音识别组件或模型尚未安装，未处理视频声音。</p>}
      <section className="analysis-grid" aria-label="AI 分析结果">
        <CopyCard title="内容摘要" text={analysis.summary} />
        <CopyCard title="开头钩子" text={analysis.hook ?? "未识别"} />
        <CopyCard title="内容结构" text={analysis.structure.map((item) => `${item.section}：${item.purpose}`).join("\n")}>
          <ol>{analysis.structure.map((item, index) => <li key={`${item.section}-${index}`}><strong>{item.section}</strong><p>{item.purpose}</p>{item.evidence !== null && <q>{item.evidence}</q>}</li>)}</ol>
        </CopyCard>
        <CopyCard title="内容来源" text={`${analysis.sourceText.mode}\n${analysis.sourceText.text ?? "未获得完整脚本"}`}>
          <p>{analysis.sourceText.mode === "caption" ? "公开页面字幕/正文" : analysis.sourceText.mode === "asr" ? "用户允许的本地语音识别" : "公开元数据"}</p>
        </CopyCard>
        <CopyCard title="爆款因素" text={analysis.viralFactors.join("\n")}><ul>{analysis.viralFactors.map((item) => <li key={item}>{item}</li>)}</ul></CopyCard>
        <CopyCard title="可复用公式" text={analysis.reusableFormula} />
      </section>
      {history.length > 1 && <details className="analysis-history"><summary>历史拆解（{history.length}）</summary>{history.map((item) => <button key={item.id} type="button" onClick={() => { setCurrent(item); setPhase("complete"); }}>{new Date(item.createdAt).toLocaleString("zh-CN")} · {item.analysis.summary}</button>)}</details>}
    </>}
  </section>;
}
