import { expect, it, vi } from "vitest";
import { screenshotPreview } from "./screenshotPreview";

const repair = vi.hoisted(() => vi.fn());
vi.mock("@/lib/command", () => ({ commandRepairScreenshotThumbnail: repair }));
vi.mock("@tauri-apps/api/core", () => ({ convertFileSrc: (path: string) => path }));
const shot = (id: number) => ({
  id, gameId: 4, filename: id + ".png", thumbnailFilename: id + ".jpg", createdAt: "", orderIndex: id,
});

it("表示時はサムネイルだけを読み、修復後もエラーなら原寸画像までで止める", async () => {
  const node = document.createElement("img");
  const preview = screenshotPreview(node, shot(1));
  expect(node.getAttribute("src")).toBe("1.jpg");
  expect(repair).not.toHaveBeenCalled();
  repair.mockResolvedValue("1.jpg");
  node.dispatchEvent(new Event("error"));
  await vi.waitFor(() => expect(node.getAttribute("src")).toBe("1.jpg?repaired=1"));
  node.dispatchEvent(new Event("error"));
  node.dispatchEvent(new Event("error"));
  expect(node.getAttribute("src")).toBe("1.png");
  expect(repair).toHaveBeenCalledOnce();
  preview.destroy();
});

it("同時に2件だけ補い、画面外や入れ替わった画像には反映しない", async () => {
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  repair.mockImplementation(async (_gameId, id) => {
    await pending;
    return id + ".jpg";
  });
  const rows = [1, 2, 3, 4].map(id => {
    const node = document.createElement("img");
    const preview = screenshotPreview(node, shot(id));
    node.dispatchEvent(new Event("error"));
    return { node, preview };
  });
  expect(repair).toHaveBeenCalledTimes(2);
  rows[0].preview.update(shot(8));
  rows[1].preview.destroy();
  rows[2].preview.destroy();
  finish();
  await vi.waitFor(() => expect(rows[3].node.getAttribute("src")).toBe("4.jpg?repaired=1"));
  expect(repair.mock.calls).toEqual([[4, 1], [4, 2], [4, 4]]);
  expect(rows[0].node.getAttribute("src")).toBe("8.jpg");
  expect(rows[1].node.getAttribute("src")).toBe("2.jpg");
  rows.forEach(({ preview }) => preview.destroy());
});
