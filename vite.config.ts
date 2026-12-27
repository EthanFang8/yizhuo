import { readFileSync } from "node:fs";
import { defineConfig } from "vite";

const appVersion = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8")).version as string;
const host = process.env.TAURI_DEV_HOST;

export default defineConfig({
  clearScreen: false,
  // 主界面，和控制电脑时的小窗
  build: { rollupOptions: { input: ["index.html", "pcbar.html"] } },
  define: { __APP_VERSION__: JSON.stringify(appVersion) },
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
});
