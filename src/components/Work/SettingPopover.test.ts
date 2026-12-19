import { get } from "svelte/store";
import { createWorkColors, WORK_COLOR } from "./workPalette";
import { tick } from "svelte";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import PlayPopover from "./PlayPopover.svelte";
import SettingPopover from "./SettingPopover.svelte";

beforeEach(() => { vi.stubGlobal("__PUBLIC_DEMO_BUILD__", false); });
afterEach(() => { vi.unstubAllGlobals(); });

const options = () => [...document.querySelectorAll("button")];

it("起動メニューの先頭は現在のユーザーで、管理者としての起動は明示したときだけ実行する", () => {
  const menu = new PlayPopover({ target: document.body });
  const events: string[] = [];
  menu.$on("play", () => events.push("play"));
  menu.$on("playAdmin", () => events.push("admin"));
  menu.$on("close", () => events.push("close"));
  try {
    const [normal, admin] = options();
    expect(normal.textContent).toContain("現在のユーザー");
    normal.click();
    expect(events).toEqual(["close", "play"]);
    admin.click();
    expect(events).toEqual(["close", "play", "close", "admin"]);
  } finally {
    menu.$destroy();
  }
});

it("登録内容の変更先を一つにまとめ、起動先があるときだけフォルダーを開ける", async () => {
  const menu = new SettingPopover({ target: document.body, props: { gameId: 12, canOpenFolder: false } });
  const events: string[] = [];
  menu.$on("selectChange", () => events.push("change"));
  menu.$on("selectDelete", () => events.push("delete"));
  menu.$on("selectOpen", () => events.push("open"));
  try {
    expect(options().some(b => b.textContent?.includes("フォルダー"))).toBe(false);
    const changes = options().filter(b => b.textContent?.includes("変更"));
    expect(changes).toHaveLength(1);
    changes[0].click();
    menu.$set({ canOpenFolder: true });
    await tick();
    options().find(b => b.textContent?.includes("フォルダー"))!.click();
    const last = options().at(-1)!;
    expect(last.textContent).toContain("削除");
    last.click();
    expect(events).toEqual(["change", "open", "delete"]);
  } finally {
    menu.$destroy();
  }
});

it("作品ごとに色を保存し、表紙の解析後も指定色を維持して自動に戻せる", async () => {
  const colors = createWorkColors();
  colors.select(801);
  const menu = new SettingPopover({ target: document.body, props: { gameId: 12 }, context: new Map([[WORK_COLOR, colors]]) });
  try {
    options().find(b => b.textContent?.includes("テーマカラー"))!.click();
    await tick();
    options().find(b => b.getAttribute("aria-label") === "ローズ")!.click();
    await tick();
    expect(get(colors.palette)?.tint).toBe("228, 73, 112");
    const picker = document.querySelector<HTMLInputElement>('input[type="color"]')!;
    picker.value = "#808080";
    picker.dispatchEvent(new Event("input"));
    await tick();
    const reopened = createWorkColors();
    reopened.select(801);
    reopened.palette.set(undefined);
    expect(get(reopened.palette)?.tint).toBe("128, 128, 128");
    reopened.select(802);
    expect(get(reopened.custom)).toBeNull();
    colors.palette.set(null);
    expect(get(colors.palette)?.tint).toBe("128, 128, 128");
    options().find(b => b.textContent?.includes("自動に戻す"))!.click();
    expect(get(colors.palette)).toBeNull();
    reopened.select(801);
    expect(get(reopened.custom)).toBeNull();
  } finally {
    colors.save(null);
    menu.$destroy();
  }
});

it("スポイトは表示位置を元画像の座標に変換し、透明部分と移動だけでは保存しない", async () => {
  const colors = createWorkColors();
  colors.select(803);
  const menu = new SettingPopover({ target: document.body, props: { gameId: 12 }, context: new Map([[WORK_COLOR, colors]]) });
  const proto = HTMLDialogElement.prototype;
  const original = Object.getOwnPropertyDescriptor(proto, "showModal");
  Object.defineProperty(proto, "showModal", { configurable: true, value: vi.fn() });
  const drawImage = vi.fn();
  const getImageData = vi.fn().mockReturnValue({ data: [12, 171, 255, 255] });
  const canvas = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    clearRect: vi.fn(), drawImage, getImageData,
  } as unknown as CanvasRenderingContext2D);
  try {
    options().find(b => b.textContent?.includes("テーマカラー"))!.click();
    await tick();
    expect(document.querySelector(".dropper")).toBeNull();
    const image = new Image();
    Object.defineProperties(image, { naturalWidth: { value: 600 }, naturalHeight: { value: 900 } });
    colors.cover.set(image);
    await tick();
    expect(document.querySelector("dialog")).toBeNull();
    document.querySelector<HTMLButtonElement>(".dropper")!.click();
    await tick();
    const dialog = document.querySelector("dialog")!;
    dialog.close = vi.fn();
    const art = dialog.querySelector("button")!;
    art.getBoundingClientRect = () => new DOMRect(10, 20, 200, 300);
    art.setPointerCapture = vi.fn();
    art.dispatchEvent(Object.assign(new MouseEvent("pointerdown", { clientX: 30, clientY: 70 }), { isPrimary: true }));
    art.dispatchEvent(new MouseEvent("pointermove", { clientX: 110, clientY: 95 }));
    art.dispatchEvent(new Event("lostpointercapture"));
    art.dispatchEvent(new MouseEvent("click", { detail: 1, clientX: 110, clientY: 95 }));
    expect(get(colors.custom)).toBeNull();
    art.dispatchEvent(Object.assign(new MouseEvent("pointerdown"), { isPrimary: true }));
    art.dispatchEvent(new Event("lostpointercapture"));
    art.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, clientX: 110, clientY: 95 }));
    expect(drawImage).toHaveBeenLastCalledWith(image, 5 - 300, 5 - 225);
    art.dispatchEvent(new WheelEvent("wheel", { deltaX: 100 }));
    art.dispatchEvent(new MouseEvent("pointermove", { clientX: 160, clientY: 170 }));
    expect(drawImage).toHaveBeenLastCalledWith(image, 5 - 420, 5 - 405);
    art.dispatchEvent(new KeyboardEvent("keydown", { key: "0" }));
    art.dispatchEvent(new MouseEvent("pointermove", { clientX: 110, clientY: 95 }));
    expect(drawImage).toHaveBeenLastCalledWith(image, 5 - 300, 5 - 225);
    expect(get(colors.custom)).toBeNull();
    getImageData.mockReturnValueOnce({ data: [0, 0, 0, 0] });
    art.dispatchEvent(new MouseEvent("click", { detail: 1, clientX: 210, clientY: 320 }));
    expect(drawImage).toHaveBeenLastCalledWith(image, 5 - 599, 5 - 899);
    expect(get(colors.custom)).toBeNull();
    art.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft" }));
    expect(drawImage).toHaveBeenLastCalledWith(image, 5 - 598, 5 - 899);
    art.click();
    expect(get(colors.custom)).toBe("#0CABFF");
    expect(dialog.close).toHaveBeenCalledOnce();
  } finally {
    if (original) Object.defineProperty(proto, "showModal", original);
    else Reflect.deleteProperty(proto, "showModal");
    canvas.mockRestore();
    colors.save(null);
    menu.$destroy();
  }
});

it("歯車の一覧ではDiscordの詳細を隠し、戻ると連携ボタンにフォーカスする", async () => {
  const menu = new SettingPopover({ target: document.body, props: { gameId: 12 } });
  try {
    const entry = () => options().find(b => b.textContent?.includes("Discord連携"));
    expect(document.querySelector("select")).toBeNull();
    const list = entry()!.closest('[role="group"]')!;
    Object.defineProperties(list, { offsetWidth: { value: 222 }, offsetHeight: { value: 203 } });
    entry()!.click();
    await tick();
    const detail = document.querySelector("select")!.closest<HTMLElement>('[role="group"]')!;
    expect(detail.style.width).toBe("222px");
    expect(detail.style.height).toBe("203px");
    expect(options().some(b => b.textContent?.includes("ライブラリから削除"))).toBe(false);
    document.querySelector<HTMLButtonElement>('[aria-label="その他の操作に戻る"]')!.click();
    await tick();
    expect(document.querySelector("select")).toBeNull();
    expect(document.activeElement).toBe(entry());
  } finally {
    menu.$destroy();
  }
});
