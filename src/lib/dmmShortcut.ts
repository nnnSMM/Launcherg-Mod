import { open } from "@tauri-apps/plugin-dialog";
import { commandDmmShortcut } from "@/lib/command";

export async function updateDmmShortcut(gameId: number, manual: boolean, disposed: () => boolean) {
  try {
    const file = manual ? await open({
      title: "この作品のDMM公式ショートカットを選択",
      filters: [{ name: "インターネット ショートカット", extensions: ["url"] }],
      multiple: false,
    }) : null;
    const path = typeof file === "string" ? file : file?.path;
    if (disposed() || (manual && !path)) return;
    const saved = await commandDmmShortcut(gameId, path ? { select: path } : "search");
    if (saved) return { saved: true, message: "起動URLを保存しました。" };
    if (saved === null) return { saved: false, message: "DMMのインストール情報と登録先を確認してください。" };
    return { message: manual
      ? "この作品の公式ショートカットと確認できませんでした。"
      : "デスクトップとスタートメニューで特定できませんでした。手動で指定してください。" };
  } catch {
    return { message: "ショートカットを更新できませんでした。もう一度お試しください。" };
  }
}
