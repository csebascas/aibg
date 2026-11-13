import { openUrl } from "@tauri-apps/plugin-opener";

/** Open public evidence outside the desktop app. Falls back cleanly in the web build. */
export function openExternal(url: string) {
  void openUrl(url).catch(() => window.open(url, "_blank", "noopener,noreferrer"));
}
