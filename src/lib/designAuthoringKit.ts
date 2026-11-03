import { designRequestPrompt, designPackSchema, type DesignPack } from "./designPack";
import { designComponentSources } from "./designAnatomy";
import { nativeDesignFoundations } from "./nativeDesignFoundation";
import { designChecklist } from "./designChecklist";
import { designAuthoringProtocol } from "./designAuthoringProtocol";
import validatorHtml from "./designAuthoringAssets/design-validator.html?raw";

export function designAuthoringKit(request: string, reference: DesignPack | null = null): string {
  return JSON.stringify({
    format: "launcherg-design-authoring-kit", version: 1,
    instructions: "これは外部AI用の制作資料です。protocol.workflowの順に処理し、outputSchemaを満たす完成JSONだけを返してください。components.template/styleは実部品のテンプレートと未コンパイルのスタイルであり、動作済みHTML/CSSではありません。styleにはSCSS/:global()/ビルド時のスコープ化前の記述を含みます。生成CSSへコピーせず、配置・詳細度・条件の根拠として参照してください。アプリの実データ・部品script・画像は含みません。nativeFoundationsはアプリが自動挿入する低優先度の土台です。filesの検査HTMLを保存して生成JSONを検査し、実画面の確認はprotocol.interactionChecksに従ってください。参考なしの場合は新しい見た目を要望から設計してください。",
    protocol: designAuthoringProtocol,
    files: [{ path: "launcherg-design-check.html", mediaType: "text/html", content: validatorHtml }],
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
