// 只在安卓上用。系统网页组件旧的手机，换账号时要把所有网页数据清一遍，各号才隔得开；
// 一桌自己记的语言、排序、置顶也在里面，会一起没掉。这里留一份，清完再写回去。
const WIPED = "yizhuo-web-data-wiped";

/** 刚做了一件会清网页数据的事（删号） */
export function ownSettingsMayBeGone(): void {
  document.dispatchEvent(new Event(WIPED));
}

export function keepOwnSettings(): void {
  if (!/Android/i.test(navigator.userAgent)) return;
  try {
    const store = window.localStorage;
    const { setItem, removeItem, clear } = Storage.prototype;
    const kept = new Map<string, string>();
    for (let i = 0; i < store.length; i += 1) {
      const key = store.key(i);
      if (key !== null) kept.set(key, store.getItem(key) ?? "");
    }
    Storage.prototype.setItem = function (key: string, value: string) {
      setItem.call(this, key, value);
      if (this === store) kept.set(String(key), String(value));
    };
    Storage.prototype.removeItem = function (key: string) {
      removeItem.call(this, key);
      if (this === store) kept.delete(String(key));
    };
    Storage.prototype.clear = function () {
      clear.call(this);
      if (this === store) kept.clear();
    };
    const writeBack = () => {
      for (const [key, value] of kept) {
        // 值没变时系统可能不往盘上写，所以先删再写
        removeItem.call(store, key);
        setItem.call(store, key, value);
      }
    };
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") writeBack();
      window.setTimeout(writeBack, 3000);
    });
    // 删掉刚开过的号也会清一遍，这时一桌一直开在前台
    document.addEventListener(WIPED, () => {
      writeBack();
      window.setTimeout(writeBack, 1500);
    });
  } catch {
    // 存不了就算了，跟以前一样
  }
}
