import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { extensionAuthoringContract } from "./extensionContract";

describe("AIへ渡す汎用保存の実装例", () => {
  it("保存中の追加を上書きせず、成功・失敗後に再開し他の情報を保持する", async () => {
    let onEvent!: (event: {type:string;name:string;id:string;token:string}) => Promise<void>;
    let complete!: () => void;
    const app = {
      state:{list:[],notes:{7:"保持"}},
      onEvent:(handler:typeof onEvent) => { onEvent=handler; },
      call:vi.fn().mockImplementationOnce(()=>new Promise<void>(resolve=>{complete=resolve;})).mockResolvedValue(undefined),
      render:vi.fn(), escape:String,
    };
    const example = extensionAuthoringContract.split("例:").at(-1)!.trim();
    runInNewContext(example, {app});
    const event = (id:string) => onEvent({type:"click",name:"add-to-list",id,token:"gesture"});
    const first = event("1");
    await event("2");
    expect(app.call).toHaveBeenCalledTimes(1);
    expect(app.render).toHaveBeenCalledWith(expect.stringContaining("保存中"));
    complete(); await first;
    await event("2");
    expect(app.call).toHaveBeenLastCalledWith("state.save", {list:[1,2],notes:{7:"保持"}}, "gesture");
    app.call.mockRejectedValueOnce(new Error("保存失敗"));
    await event("3");
    expect(app.render).toHaveBeenCalledWith("<p>保存失敗</p>");
    await event("4");
    expect(app.call).toHaveBeenLastCalledWith("state.save", {list:[1,2,4],notes:{7:"保持"}}, "gesture");
  });
});
