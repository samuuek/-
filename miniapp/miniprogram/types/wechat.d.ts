declare const wx: {
  cloud: {
    init(options: { traceUser?: boolean }): void;
    callFunction(options: { name: "api"; data: unknown }): Promise<{ result: unknown }>;
  };
  reLaunch(options: { url: string }): void;
  setClipboardData(options: { data: string; success?(): void }): void;
  showToast(options: { title: string; icon: "none" }): void;
};

declare function App<T>(options: T): T;
declare function Page<T>(options: T): T;
declare function Component<T>(options: T): T;
declare function getApp<T = unknown>(): T;
