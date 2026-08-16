import { useState } from "react";
import { SearchPage } from "../features/search/SearchPage";
import { PlatformAccounts } from "../features/settings/PlatformAccounts";

const navigationItems = [
  "热门发现",
  "主题搜索",
  "收藏视频",
  "历史任务",
  "导出记录",
  "平台与模型设置"
];

export function App() {
  const [page, setPage] = useState<"search" | "settings">("search");
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand-mark" aria-hidden="true"><span /><span /><span /></div>
        <h1>视频灵感雷达</h1>
        <p className="brand-caption">在热度里找到值得拆解的灵感</p>
        <nav aria-label="主导航">
          {navigationItems.map((item) => (
            <a
              className={(page === "search" && item === "主题搜索") || (page === "settings" && item === "平台与模型设置") ? "active" : undefined}
              href="#"
              key={item}
              onClick={(event) => {
                if (item !== "主题搜索" && item !== "平台与模型设置") return;
                event.preventDefault();
                setPage(item === "主题搜索" ? "search" : "settings");
              }}
            >
              {item}
            </a>
          ))}
        </nav>
        <p className="privacy-note">数据仅保存在此电脑</p>
      </aside>
      <main className="app-content">
        {page === "search" ? <SearchPage /> : <PlatformAccounts />}
      </main>
    </div>
  );
}
