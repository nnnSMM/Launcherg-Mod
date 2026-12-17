import { afterEach, describe, expect, it, vi } from "vitest";
import { open } from "@tauri-apps/plugin-dialog";
import InputPath from "./InputPath.svelte";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

let component: InputPath | undefined;

afterEach(() => {
  component?.$destroy();
  component = undefined;
  document.body.innerHTML = "";
  vi.mocked(open).mockReset();
});

describe("InputPath", () => {
  it.each([
    { directory: false, selection: { path: "C:\\Games\\game.exe", size: 1 }, expected: "C:\\Games\\game.exe" },
    { directory: false, selection: "C:\\Games\\作品名.URL", expected: "C:\\Games\\作品名.URL" },
    { directory: true, selection: "C:\\Games", expected: "C:\\Games" },
  ])("selects a path from the $directory dialog", async ({ directory, selection, expected }) => {
    vi.mocked(open).mockResolvedValue(selection as never);
    component = new InputPath({
      target: document.body,
      props: { path: "", label: "Path", directory },
    });
    let updatedPath: string | undefined;
    component.$on("update", (event) => {
      updatedPath = event.detail.value;
    });

    document.body.querySelector("button")?.click();

    await vi.waitFor(() => expect(updatedPath).toBe(expected));
    expect(vi.mocked(open)).toHaveBeenCalledWith(expect.objectContaining({ directory }));
    if (!directory) {
      expect(vi.mocked(open)).toHaveBeenCalledWith(expect.objectContaining({
        filters: [{ name: "ゲームの起動ファイル", extensions: ["exe", "lnk", "url"] }],
      }));
    }
    expect((document.body.querySelector("input") as HTMLInputElement).value).toBe(expected);
  });
});
