import { afterEach, describe, expect, it, vi } from "vitest";
import type { CollectionElement } from "./types";
import { callExtensionApi, extensionData, loadExtensionState, withExtensionApiDeadline } from "./extensionApi";
import { labExtensionPack as exampleExtensionPack } from "./extensionLabExample";
const work = { id: 7, gamename: "作品", brandname: "ブランド", exePath: "E:/private/game.exe", thumbnail: "E:/private/cover.png", playStatus: 0, totalPlayTimeSeconds: 3600, likeAt: null } as CollectionElement;
function context() {
  let used = false;
  return { collection: () => [work], consumeGesture: (token: unknown) => { if (token !== "click" || used) return false; used = true; return true; }, history: vi.fn().mockResolvedValue([{collectionElementId:7,playDate:"2026-10-10",playTimeSeconds:3600},{collectionElementId:8,playDate:"2026-10-10",playTimeSeconds:10}]), openWork: vi.fn(), openRoute: vi.fn(), launch: vi.fn(), update: vi.fn(), openHelp: vi.fn() };
}
describe("拡張が利用するデータと操作API", () => {
  afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); vi.useRealTimers(); });
  it("5秒より長いネイティブ応答を待ち、40秒経過時は停止を通知する", async () => {
    vi.useFakeTimers(); const onTimeout = vi.fn();
    const slow = withExtensionApiDeadline(new Promise(resolve => setTimeout(() => resolve("保存済み"), 10000)), onTimeout);
    await vi.advanceTimersByTimeAsync(10000); await expect(slow).resolves.toBe("保存済み"); expect(onTimeout).not.toHaveBeenCalled();
    const pending = withExtensionApiDeadline(new Promise(() => {}), onTimeout);
    const failed = expect(pending).rejects.toThrow("応答がありません");
    await vi.advanceTimersByTimeAsync(40000); await failed; expect(onTimeout).toHaveBeenCalledOnce(); expect(vi.getTimerCount()).toBe(0);
  });
  it("許可された作品情報だけを渡し、パスと未許可データを渡さない", () => {
    const data = extensionData(exampleExtensionPack.extension, [work], "/stats", "dark", false, null);
    expect(data.library[0]).toMatchObject({id:7,title:"作品",launchable:true});
    expect(JSON.stringify(data)).not.toContain("private"); expect(data).not.toHaveProperty("queue");
    expect(extensionData({...exampleExtensionPack.extension,permissions:[]}, [work], "/", "dark", false, null)).toMatchObject({library:[]});
  });
  it("起動・保存・状態編集には権限と実操作が必要で、同じ操作tokenを再利用できない", async () => {
    const host = context(), extension = exampleExtensionPack.extension;
    await expect(callExtensionApi(extension, host, "game.launch", {id:7}, undefined)).rejects.toThrow("画面の操作");
    await expect(callExtensionApi({...extension,permissions:[]}, host, "game.launch", {id:7}, "click")).rejects.toThrow("許可");
    await callExtensionApi(extension, host, "state.save", {list:[7],tags:{7:["候補"]}}, "click");
    expect(loadExtensionState(extension.id)).toEqual({list:[7],tags:{7:["候補"]}});
    await expect(callExtensionApi(extension, host, "game.launch", {id:7}, "click")).rejects.toThrow("画面の操作");
    expect(host.launch).not.toHaveBeenCalled();
  });
  it("任意コマンド・未登録ID・外部画面・無効な状態値を拒否する", async () => {
    for (const [method,args] of [["invoke",{}],["game.launch",{id:999}],["route.open",{route:"https://example.com"}],["library.update",{ids:[7],status:9}],["library.update",{ids:[7,7],status:1}],["queue.move",{id:7,direction:100}]] as const) await expect(callExtensionApi(exampleExtensionPack.extension, context(), method, args, "click")).rejects.toThrow();
  });
  it("日別記録・状態更新を既存の操作に接続し、専用リストAPIは提供しない", async () => {
    const host = context();
    expect(await callExtensionApi(exampleExtensionPack.extension, host, "history.read", {}, null)).toEqual([{id:7,date:"2026-10-10",seconds:3600}]);
    await callExtensionApi(exampleExtensionPack.extension, host, "library.update", {ids:[7],status:2}, "click"); expect(host.update).toHaveBeenCalledWith([7],2,undefined);
    const legacy = {...exampleExtensionPack.extension, permissions:["queue.read", "queue.write"] as const};
    for (const method of ["queue.toggle", "queue.move"]) await expect(callExtensionApi({...legacy,permissions:[...legacy.permissions]}, context(), method, {id:7,direction:1}, "click")).rejects.toThrow("許可");
  });
  it("新機能のデータを拡張別に保存し、容量や保存失敗でも既存データを保持する", async () => {
    const ext = exampleExtensionPack.extension;
    await callExtensionApi(ext, context(), "state.save", {goalHours:400,notes:{7:"楽しみたいこと"}}, "click");
    expect(loadExtensionState(ext.id)).toEqual({goalHours:400,notes:{7:"楽しみたいこと"}});
    expect(loadExtensionState("other-pack")).toBeNull();
    await expect(callExtensionApi(ext, context(), "state.save", "あ".repeat(30000), "click")).rejects.toThrow("64KB");
    vi.spyOn(Storage.prototype,"setItem").mockImplementation(()=>{throw new Error("quota");});
    await expect(callExtensionApi(ext, context(), "state.save", {}, "click")).rejects.toThrow("quota");
    expect(loadExtensionState(ext.id)).toMatchObject({goalHours:400});
  });
  it("ヘルプを開くには移動権限と実操作を要求し、任意URLを渡さない", async () => {
    const host = context();
    await expect(callExtensionApi(exampleExtensionPack.extension,host,"help.open",{},null)).rejects.toThrow("画面の操作");
    await callExtensionApi(exampleExtensionPack.extension,host,"help.open",{url:"https://untrusted.example"},"click");
    expect(host.openHelp).toHaveBeenCalledWith();
    await expect(callExtensionApi({...exampleExtensionPack.extension,permissions:[]},context(),"help.open",{},"click")).rejects.toThrow("許可");
  });
});
