import { SearchPage } from "../features/search/SearchPage";

const navigationItems = [
  "热门发现",
  "主题搜索",
  "收藏视频",
  "历史任务",
  "导出记录",
  "平台与模型设置"
];

export function App() {
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand-mark" aria-hidden="true"><span /><span /><span /></div>
        <h1>视频灵感雷达</h1>
        <p className="brand-caption">在热度里找到值得拆解的灵感</p>
        <nav aria-label="主导航">
          {navigationItems.map((item) => (
            <a className={item === "主题搜索" ? "active" : undefined} href="#" key={item}>
              {item}
            </a>
          ))}
        </nav>
        <p className="privacy-note">数据仅保存在此电脑</p>
      </aside>
      <main className="app-content">
        <SearchPage />
      </main>
    </div>
  );
}
