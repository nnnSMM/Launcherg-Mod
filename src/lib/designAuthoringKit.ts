import { designRequestPrompt, designPackSchema, type DesignPack } from "./designPack";
import { designComponentSources } from "./designAnatomy";
import { nativeDesignFoundations } from "./nativeDesignFoundation";
import { designChecklist } from "./designChecklist";

export function designAuthoringKit(request: string, reference: DesignPack | null = null): string {
  return JSON.stringify({
    format: "launcherg-design-authoring-kit", version: 1,
    instructions: "これは制作資料です。完成デザインとしてアプリに読み込まず、依頼文と一緒に外部AIへ渡してください。componentsは実テンプレートのソースで、実行済みのHTMLではありません。scripts・実データ・画像は含みません。外部AIは必要な構成と部品だけ順に読み、CSSの対象・条件・inline指定・部品境界を照合してください。nativeFoundationsはアプリが低優先度のCSSレイヤーへ自動挿入する土台です。これを出力JSONへ丸ごとコピーする必要はありません。参考なしでも構造資料は含みますが、参考デザインのJSONは含みません。新しいデザインの見た目はユーザー要望から設計してください。",
    request: designRequestPrompt(request, reference),
    checklist: designChecklist,
    outputSchema: designPackSchema,
    nativeFoundations: nativeDesignFoundations,
    tooltipTemplate: '<div data-tippy-root><div class="tippy-box" data-theme="default|titlebar|image-bg"><div class="tippy-content">説明</div></div></div>',
    components: designComponentSources,
  }, null, 2);
}

export async function saveDesignAuthoringKit(contents: string): Promise<boolean> {
  if ((window as Window & {__TAURI_INTERNALS__?: unknown}).__TAURI_INTERNALS__) {
    const [{save}, {writeFile}] = await Promise.all([import("@tauri-apps/plugin-dialog"), import("@tauri-apps/plugin-fs")]);
    const path = await save({defaultPath:"launcherg-design-authoring-kit.json", filters:[{name:"制作資料", extensions:["json"]}]});
    if (!path) return false;
    await writeFile(path, new TextEncoder().encode(contents));
  } else {
    const url = URL.createObjectURL(new Blob([contents], {type:"application/json;charset=utf-8"}));
    const link = document.createElement("a");
    link.href = url; link.download = "launcherg-design-authoring-kit.json";
    try { document.body.append(link); link.click(); }
    finally { link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
  }
  return true;
}
