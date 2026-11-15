import { designRequestPrompt, designPackSchema, type DesignPack } from "./designPack";
import { designComponentSources } from "./designAnatomy";
import { nativeDesignFoundations } from "./nativeDesignFoundation";
import { designChecklist } from "./designChecklist";
import { designAuthoringProtocol } from "./designAuthoringProtocol";
import { automaticDesignSchema } from "./automaticDesign";
import validatorHtml from "./designAuthoringAssets/design-validator.html?raw";

export function designAuthoringKit(request: string, reference: DesignPack | null = null): string {
  return JSON.stringify({
    format: "launcherg-design-authoring-kit", version: 1,
    instructions: reference
      ? "protocol.workflowに沿って制作してください。components.template/styleは配置・詳細度・表示条件の資料です。CSSはアプリ実行用へ整えてください。"
      : "requestとoutputSchemaに従って全画面のデザインを決めてください。アプリが画面の組み立てと検査を実行します。",
    ...(reference ? {
      protocol: designAuthoringProtocol,
      nativeFoundations: nativeDesignFoundations,
      tooltipTemplate: '<div data-tippy-root><div class="tippy-box" data-theme="default|titlebar|image-bg"><div class="tippy-content">説明</div></div></div>',
      components: designComponentSources,
    } : {}),
    files: [{ path: "launcherg-design-check.html", mediaType: "text/html", content: validatorHtml }],
    request: designRequestPrompt(request, reference),
    checklist: designChecklist,
    outputSchema: reference ? designPackSchema : automaticDesignSchema,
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
