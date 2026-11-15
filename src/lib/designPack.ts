import { extensionAuthoringContract } from "./extensionContract";
import { designAuthoringGuide, designReferenceGuide } from "./designAuthoring";
import { designAnatomyGuide } from "./designAnatomy";
import { designPackSchema, type DesignPack } from "./designPackCore";
import { designAuthoringProtocol } from "./designAuthoringProtocol";
import { automaticDesignPrompt, designOutputInstruction } from "./automaticDesign";
export * from "./designPackCore";

export function designRequestPrompt(request: string, reference: DesignPack | null = null): string {
  if (!reference) return automaticDesignPrompt(request);
  return `Launcherg-ModのUIを要望に沿って設計してください。要望: ${request.trim() || "独創的で読みやすく、作品画像を魅力的に見せるUI"}\n${designOutputInstruction}\n制作プロトコル:\n${JSON.stringify(designAuthoringProtocol, null, 2)}\n${designAuthoringGuide}\n${designAnatomyGuide(reference.extension.nativeLayout)}\n実行環境と公開APIの契約:\n${extensionAuthoringContract}\nJSON Schema:\n${JSON.stringify(designPackSchema, null, 2)}\n${designReferenceGuide(reference)}\n参考の実装:\n${JSON.stringify(reference, null, 2)}`;
}
