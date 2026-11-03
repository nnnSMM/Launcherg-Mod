import { extensionAuthoringContract } from "./extensionContract";
import { designAuthoringGuide, designReferenceGuide } from "./designAuthoring";
import { designAnatomyGuide } from "./designAnatomy";
import { designPackSchema, type DesignPack } from "./designPackCore";
import { designAuthoringProtocol } from "./designAuthoringProtocol";
export * from "./designPackCore";

export function designRequestPrompt(request: string, reference: DesignPack | null = null): string {
  const example = reference ? `\n${designReferenceGuide(reference)}\n参考の実装（作品名・履歴・メモは自動収集していません）:\n${JSON.stringify(reference, null, 2)}` : "\n参考デザインは指定されていません。接続方法の例は見た目の指定ではありません。要望から独自に設計してください。";
  return `Launcherg-Modの新しいUIと機能を実装してください。要望: ${request.trim() || "独創的で読みやすく、作品画像を魅力的に見せるUI"}\n返答はJSONオブジェクト1つだけ。説明やコード囲みは不要です。extensionのHTML/CSS/JavaScriptを実装し、動く画面を返してください。palettesは省略可能。指定する場合、色は#RRGGBB、text/muted/accentはbackground/surface/raisedすべてに対してコントラスト4.5以上、actionTextはaccentに対して4.5以上。ファイル全体はUTF-8で64KB以内。\n制作プロトコル（機械可読・先に照合）:\n${JSON.stringify(designAuthoringProtocol, null, 2)}\n制作資料にはcomponents.template/styleとfiles内のオフライン検査HTMLがあります。添付がない場合、資料固有の照合と検査は未実施として扱い、確認済みと推測しないでください。\n${designAuthoringGuide}\n${designAnatomyGuide(reference?.extension.nativeLayout)}\n実行環境と公開APIの契約:\n${extensionAuthoringContract}\nJSON Schema:\n${JSON.stringify(designPackSchema, null, 2)}${example}`;
}
