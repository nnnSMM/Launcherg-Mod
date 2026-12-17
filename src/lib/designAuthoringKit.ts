import { designPackSchema, designRequestPrompt, type DesignPack } from "./designPack";
import { designChecklist } from "./designChecklist";
import { automaticDesignSchema } from "./automaticDesign";
import { extensionAuthoringContract } from "./extensionContract";
import { workspaceScript } from "./designWorkspace";
import { nativeDesignFoundations } from "./nativeDesignFoundation";
import components from "./designAuthoringAssets/components.json";
import validatorHtml from "./designAuthoringAssets/design-validator.html?raw";
import frontendDesignLicense from "./designSkills/frontend-design/LICENSE.txt?raw";

export function designAuthoringKit(request: string, reference: DesignPack | null = null): string {
  return JSON.stringify({
    format: "launcherg-design-authoring-kit", version: 1,
    instructions: "requestに沿ってlauncherg-extensionを制作します。既存構成に操作接続を任せる指定がある場合は、任意CSSを指定できるlauncherg-designも使えます。workspaceExampleは接続例、componentsは実装資料、referenceは外観と操作の参考です。アプリが取込時に検査します。",
    files: [{ path: "launcherg-design-check.html", mediaType: "text/html", content: validatorHtml }],
    request: designRequestPrompt(request, reference),
    checklist: designChecklist,
    outputSchema: {oneOf: [automaticDesignSchema, designPackSchema]},
    runtimeContract: extensionAuthoringContract,
    designGuidanceSource: {
      name: "Anthropic frontend-design",
      url: "https://github.com/anthropics/skills/tree/dbd4588f9e1033efb41dad4bef2f7947c8993d44/skills/frontend-design",
      license: frontendDesignLicense,
    },
    workspaceExample: {view: "workspace", nativeLayout: "session", permissions: ["native.ui", "library.read", "route.open"],
      nativeRoutes: ["/settings/shortcut"], html: "", javascript: workspaceScript(true),
      css: ".ai-shell{height:100%;display:grid;grid-template-rows:auto minmax(0,1fr)}.ai-content{height:100%;min-height:0;min-width:0}"},
    components,
    nativeFoundations: nativeDesignFoundations,
    ...(reference ? {reference} : {}),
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
