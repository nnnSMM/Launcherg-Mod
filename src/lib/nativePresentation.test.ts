import { afterEach, describe, expect, it } from "vitest";
import { nativePresentation } from "./nativePresentation";
afterEach(() => document.body.replaceChildren());
describe("隔離部品から開くメニューとモーダルの配色", () => {
  it("portalで位置と色を保持し、明暗変更を追従して破棄時に監視を止める", async () => {
    const host = document.createElement("main"); document.body.append(host);
    const root = host.attachShadow({mode:"open"}), source = document.createElement("div"), sheet = document.createElement("style"); root.append(sheet,source);
    source.style.setProperty("--color-bg-primary","34, 32, 29");
    source.style.setProperty("--atelier-art-ground","28, 26, 23");
    source.style.setProperty("--private-value","do-not-copy");
    const popup = document.createElement("div"); popup.style.left = "120px"; root.append(popup);
    const action = nativePresentation(source)(popup)!; document.body.append(popup);
    expect(popup.style.left).toBe("120px");
    expect(popup.style.getPropertyValue("--color-bg-primary")).toBe("34, 32, 29");
    expect(popup.style.getPropertyValue("--atelier-art-ground")).toBe("28, 26, 23");
    expect(popup.style.getPropertyValue("--private-value")).toBe("");
    source.style.setProperty("--color-bg-primary","246, 242, 233"); host.dataset.theme = "light";
    await Promise.resolve();
    expect(popup.style.getPropertyValue("--color-bg-primary")).toBe("246, 242, 233");
    popup.setAttribute("style","left:180px"); action.update();
    expect(popup.style.left).toBe("180px"); expect(popup.style.getPropertyValue("--color-bg-primary")).toBe("246, 242, 233");
    action.destroy(); source.style.setProperty("--color-bg-primary","0, 0, 0"); host.dataset.theme = "dark"; sheet.textContent = ":host{}"; await Promise.resolve();
    expect(popup.style.getPropertyValue("--color-bg-primary")).toBe("246, 242, 233");
  });
  it("標準画面のportalの配色は上書きしない", () => {
    const node = document.createElement("div"); document.body.append(node);
    expect(nativePresentation()(node)).toBeUndefined(); expect(node.style.length).toBe(0);
  });
  it("後から生成されたタイトルバーの色をモーダルに渡す", () => {
    const host = document.createElement("div"); document.body.append(host);
    const source = document.createElement("button"); host.attachShadow({mode:"open"}).append(source);
    source.style.setProperty("--color-bg-secondary", "25, 35, 46");
    const panel = document.createElement("div"); document.body.append(panel);
    const action = nativePresentation(() => source)(panel)!;
    expect(panel.style.getPropertyValue("--color-bg-secondary")).toBe("25, 35, 46");
    action.destroy();
  });
});
