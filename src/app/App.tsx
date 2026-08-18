import { useState } from "react";
import { SearchPage } from "../features/search/SearchPage";
import { PlatformAccounts } from "../features/settings/PlatformAccounts";
import { LocalModelSettings } from "../features/settings/LocalModelSettings";
import { SoftwareAccount } from "../features/settings/SoftwareAccount";
import { TrendingPage } from "../features/trending/TrendingPage";
import { ExportHistory } from "../features/export/ExportHistory";

const navigationItems = [
  "热门发现",
  "主题搜索",
  "收藏视频",
  "历史任务",
  "导出记录",
  "平台与模型设置"
];

export function App() {
  const [page, setPage] = useState<"trending" | "search" | "exports" | "settings">("search");
  const [searchSeed, setSearchSeed] = useState("");
  const [currentSearchJobId, setCurrentSearchJobId] = useState<string | undefined>();
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand-mark" aria-hidden="true"><span /><span /><span /></div>
        <h1>视频灵感雷达</h1>
        <p className="brand-caption">在热度里找到值得拆解的灵感</p>
        <nav aria-label="主导航">
          {navigationItems.map((item) => (
            <a
              className={(page === "trending" && item === "热门发现") || (page === "search" && item === "主题搜索") || (page === "exports" && item === "导出记录") || (page === "settings" && item === "平台与模型设置") ? "active" : undefined}
              href="#"
              key={item}
              onClick={(event) => {
                if (item !== "热门发现" && item !== "主题搜索" && item !== "导出记录" && item !== "平台与模型设置") return;
                event.preventDefault();
                setPage(item === "热门发现" ? "trending" : item === "主题搜索" ? "search" : item === "导出记录" ? "exports" : "settings");
              }}
            >
              {item}
            </a>
          ))}
        </nav>
        <p className="privacy-note">数据仅保存在此电脑</p>
      </aside>
      <main className="app-content">
        <div hidden={page !== "trending"}>
          <TrendingPage currentSearchJobId={currentSearchJobId} onSearchTopic={(topic) => { setSearchSeed(topic); setPage("search"); }} />
        </div>
        {page !== "trending" && (page === "search"
          ? <SearchPage initialSearchText={searchSeed} onSearchJobStarted={setCurrentSearchJobId} />
          : page === "exports" ? <ExportHistory />
            : <div className="settings-page"><SoftwareAccount /><PlatformAccounts /><LocalModelSettings /></div>)}
      </main>
    </div>
  );
}
