import { skyWay } from "./skyway";
import { memo } from "./memoState";

export { memo };

export function updateAndSyncMemo(workId: number, value: string) {
  localStorage.setItem(`smde_memo-${workId}`, value);
  memo.update((memos) => {
    const filtered = memos.filter((m) => m.workId !== workId);
    return [{ workId, value, lastModified: "local" }, ...filtered];
  });
  skyWay.syncMemo(workId, value);
}
