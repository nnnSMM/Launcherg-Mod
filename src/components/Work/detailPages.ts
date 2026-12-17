export const pageTabs = [
  { id: "overview", label: "概要" },
  { id: "record", label: "記録" },
  { id: "memo", label: "メモ" },
  { id: "screenshots", label: "スクリーンショット" },
] as const;

export function initialDetailPage() {
  const saved = localStorage.getItem("last_active_detail_page");
  return pageTabs.find(page => page.id === saved)?.id ?? "overview";
}
