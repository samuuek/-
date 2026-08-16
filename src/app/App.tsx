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
    <main>
      <h1>视频灵感雷达</h1>
      <nav aria-label="主导航">
        {navigationItems.map((item) => (
          <a href="#" key={item}>
            {item}
          </a>
        ))}
      </nav>
    </main>
  );
}
