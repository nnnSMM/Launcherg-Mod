import { readDesignImport } from "./automaticDesign";
import { extensionMarkup } from "./extensionRuntime";
import { designAuthoringProtocol } from "./designAuthoringProtocol";

type Check = { id: string; status: "pass" | "fail" | "not-run"; message: string };

function inspectDesignPack(text: string) {
  const checks: Check[] = [];
  const run = (id: string, check: () => void) => {
    try { check(); checks.push({ id, status: "pass", message: "確認済み" }); }
    catch (error) { checks.push({ id, status: "fail", message: error instanceof Error ? error.message : String(error) }); }
  };
  let pack: ReturnType<typeof readDesignImport> | undefined;
  run("app-import", () => { pack = readDesignImport(text); });
  if (pack) {
    const extension = pack.extension;
    run("javascript-syntax", () => {
      try { new Function("return async function(){\n" + extension.javascript + "\n}"); }
      catch (error) { throw new Error(`extension.javascript: ${error instanceof Error ? error.message : String(error)}`); }
    });
    run("initial-interactions", () => {
      const template = document.createElement("template");
      template.innerHTML = extension.html;
      for (const element of template.content.querySelectorAll("a,button,input,select,textarea,[data-event]")) {
        const sanitized = extensionMarkup(element.outerHTML).firstElementChild;
        if (!sanitized || [...element.attributes].some(attribute => /^(?:href|on\w+)$/.test(attribute.name) && !sanitized.hasAttribute(attribute.name))) {
          throw new Error("初期HTMLのリンク/イベント属性がアプリで除去されます。href/onclickではなくdata-eventとapp.onEventからwork.open/route.openなどを呼んでください。");
        }
      }
    });
    run("initial-native-slot", () => {
      const slots = extensionMarkup(extension.html).querySelectorAll("[data-native-view]");
      if (slots.length > 1) throw new Error("標準部品slotは1画面に1つまでです。");
      if (slots.length && (!extension.permissions.includes("native.ui") || !extension.permissions.includes("library.read"))) throw new Error("標準部品slotにはnative.uiとlibrary.readが必要です。");
      if (slots.length && extension.view === "workspace") throw new Error("初期HTMLの固定slotは詳細などへの直接移動と両立しません。htmlを空にし、初回描画とapp.onDataで現在routeのslotを描いてください。");
    });
  }
  return {pack, checks};
}

export function validateDesignImport(text: string) {
  const {pack, checks} = inspectDesignPack(text);
  const failure = checks.find(check => check.status === "fail" && check.id !== "initial-interactions");
  if (failure || !pack) throw new Error(failure?.message ?? "デザインを読み込めません。");
  return pack;
}

export function preflightDesignPack(text: string) {
  const {checks} = inspectDesignPack(text);
  for (const check of designAuthoringProtocol.interactionChecks) checks.push({ id: check.id, status: "not-run", message: check.expected });
  return {
    format: "launcherg-design-preflight", version: 1,
    staticStatus: checks.some(check => check.status === "fail") ? "fail" : "pass",
    interactionStatus: "not-run",
    scope: "アプリ取込と同じ形式・配色・CSS制約・タイトルバー検証、およびJS構文と初期slot検査。生成JSは実行しません。動的HTML、詳細遷移、ボタン可視性、CSSの全構文・実寸法は未検証です。",
    checks,
  };
}
