import { useCallback, useEffect, useRef, useState } from "react";
import type { LocalModelHealth, LocalModelInfo } from "../../types/radar-api";

const stateNames = {
  "not-installed": "尚未安装",
  stopped: "服务未运行",
  ready: "运行正常",
  error: "模型配置异常",
} as const;

function formatBytes(value: number): string {
  return `${(value / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

export function LocalModelSettings() {
  const bridge = window.radar?.analysis;
  const [health, setHealth] = useState<LocalModelHealth | null>(null);
  const [models, setModels] = useState<LocalModelInfo[]>([]);
  const [available, setAvailable] = useState(bridge !== undefined);
  const requestSequence = useRef(0);
  const mounted = useRef(true);

  const refresh = useCallback(async () => {
    const request = ++requestSequence.current;
    if (bridge === undefined) {
      if (mounted.current && request === requestSequence.current) setAvailable(false);
      return;
    }
    try {
      const [nextHealth, nextModels] = await Promise.all([bridge.health(), bridge.models()]);
      if (mounted.current && request === requestSequence.current) {
        setHealth(nextHealth);
        setModels(nextModels);
        setAvailable(true);
      }
    } catch {
      if (mounted.current && request === requestSequence.current) {
        setHealth(null);
        setModels([]);
        setAvailable(false);
      }
    }
  }, [bridge]);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => { mounted.current = false; };
  }, [refresh]);

  const selected = models.find((model) => model.name === health?.configuration.selectedModel);
  return (
    <section className="local-model-settings" aria-labelledby="local-model-heading">
      <header className="settings-header">
        <h2 id="local-model-heading">本地模型</h2>
        <p>模型只在此电脑运行；未启用时仍可正常搜索和导出。</p>
      </header>
      <article className="model-card">
        <div className="model-card__status">
          <span>服务状态</span>
          <strong>{available && health !== null ? stateNames[health.status.state] : "模型服务不可用"}</strong>
        </div>
        <dl className="model-details">
          <div><dt>选中模型</dt><dd>{health?.configuration.selectedModel ?? "暂无"}</dd></div>
          <div><dt>预计大小</dt><dd>{selected === undefined ? "暂无数据" : formatBytes(selected.estimatedSizeBytes)}</dd></div>
          <div><dt>存储目录</dt><dd>{health?.configuration.storageDirectory || "尚未设置"}</dd></div>
        </dl>
        <div className="model-actions">
          <button className="primary-button" type="button" disabled={!available} onClick={() => void refresh()}>检查环境</button>
          <a className="secondary-button" href="#local-model-install-guide">安装说明</a>
          <span>仅搜索与导出</span>
        </div>
        <div id="local-model-install-guide" className="model-guide">
          <h3>安装说明</h3>
          <p>请自行安装并启动兼容的本地模型服务。本工具不会自动下载模型、启动安装程序或修改系统设置。</p>
        </div>
      </article>
    </section>
  );
}
