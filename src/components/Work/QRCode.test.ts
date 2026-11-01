import { afterEach, expect, it, vi } from "vitest";
import { tick } from "svelte";

const mocks = vi.hoisted(() => ({ connect: vi.fn() }));
vi.mock("@/store/skyway", () => ({skyWay:{connectLan:mocks.connect,cleanup:vi.fn(),lanAddresses:vi.fn().mockResolvedValue([])}}));
vi.mock("qrious", () => ({default:vi.fn()}));
vi.mock("svelte", async () => {
  const actual = await vi.importActual<typeof import("svelte")>("svelte");
  return {...actual,onMount:(callback:()=>void | (()=>void))=>{
    const cleanup=callback(); if(typeof cleanup === "function") actual.onDestroy(cleanup);
  }};
});
import QRCode from "./QRCode.svelte";

afterEach(() => { document.body.replaceChildren(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

it("接続失敗を表示し、再試行でQRを表示して認証情報を画面に出さない", async () => {
  vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
  mocks.connect.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce("https://example.test/companion?roomId=123&authToken=secret");
  const component = new QRCode({target:document.body,props:{isOpen:true}});
  try {
    await vi.waitFor(()=>expect(document.querySelector('[role="alert"]')?.textContent).toContain("開始できませんでした"));
    const retry = [...document.querySelectorAll("button")].find(button=>button.textContent?.includes("再試行"))!;
    retry.click(); await tick();
    await vi.waitFor(()=>expect(document.querySelector("canvas")).toBeTruthy());
    expect(document.body.textContent).not.toContain("secret");
    expect(document.body.textContent).toContain("roomId=123");
    expect(mocks.connect).toHaveBeenCalledTimes(2);
  } finally { component.$destroy(); }
});
