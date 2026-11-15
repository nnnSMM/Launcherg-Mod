import { designRequestPrompt, type DesignPack } from "./designPack";
import { designChecklist } from "./designChecklist";
import { automaticDesignSchema } from "./automaticDesign";
import validatorHtml from "./designAuthoringAssets/design-validator.html?raw";

export function designAuthoringKit(request: string, reference: DesignPack | null = null): string {
  return JSON.stringify({
    format: "launcherg-design-authoring-kit", version: 1,
    instructions: "requestとoutputSchemaに従って全画面のデザインを決めてください。アプリが画面の組み立てと検査を実行します。",
    files: [{ path: "launcherg-design-check.html", mediaType: "text/html", content: validatorHtml }],
    request: designRequestPrompt(request, reference),
    checklist: designChecklist,
    outputSchema: automaticDesignSchema,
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
