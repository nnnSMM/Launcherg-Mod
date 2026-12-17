import { sessionTitlebar } from "./sessionTitlebar";

const sidebar = '<button data-titlebar-action="sidebar" aria-label="目録の表示を切り替える" title="目録の表示を切り替える"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/></svg></button>';
const home = '<button data-titlebar-action="home" aria-label="ホーム" title="ホーム"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 10 9-7 9 7v10H3zM9 20v-8h6v8"/></svg></button>';

export const desktopTitlebarHtml = sessionTitlebar.html
  .replace('<nav class="titlebar-history" aria-label="履歴">', '<nav class="titlebar-history" aria-label="履歴">' + sidebar);

export const previousDesktopTitlebarHtml = desktopTitlebarHtml
  .replace('<span class="divider">', home + '<span class="divider">');
