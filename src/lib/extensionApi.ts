import type { CollectionElement, CollectionElementDailyPlayTime, PlayStatus } from "./types";
import type { DesignExtension, ExtensionPermission } from "./designPack";

export function withExtensionApiDeadline<T>(operation: Promise<T>, onTimeout = () => {}): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => { onTimeout(); reject(new Error("操作の応答がありません。標準画面で結果を確認し、再度お試しください。")); }, 40000); });
  return Promise.race([operation, timeout]).finally(() => clearTimeout(timer));
}

export function extensionData(extension: DesignExtension, collection: CollectionElement[], queue: number[], route: string, theme: string, loading: boolean, error: string | null) {
  return { route, theme, loading, error,
    library: extension.permissions.includes("library.read") ? collection.map(({ id, gamename, brandname, sellday, installAt, firstPlayAt, lastPlayAt, likeAt, playStatus, totalPlayTimeSeconds, registeredAt, updatedAt, exePath, lnkPath }) =>
      ({ id, title: gamename, brand: brandname, releaseDate: sellday, installedAt: installAt, firstPlayedAt: firstPlayAt, lastPlayedAt: lastPlayAt, liked: !!likeAt, status: playStatus, playSeconds: totalPlayTimeSeconds, registeredAt, updatedAt, launchable: !!(exePath || lnkPath) })) : [],
    queue: extension.permissions.includes("queue.read") ? queue.filter(id => collection.some(work => work.id === id)) : [],
  };
}
export function loadExtensionState(id: string): unknown {
  try { const text = localStorage.getItem(`ai-extension-state:${id}`); return text && text.length <= 65536 ? JSON.parse(text) : null; } catch { return null; }
}
export function saveExtensionState(id: string, value: unknown): void {
  const text = JSON.stringify(value);
  if (typeof text !== "string" || new TextEncoder().encode(text).byteLength > 65536) throw new Error("拡張の保存データは64KB以内にしてください。");
  localStorage.setItem(`ai-extension-state:${id}`, text);
}
type Host = {
  collection: () => CollectionElement[];
  consumeGesture: (token: unknown) => boolean;
  history: () => Promise<CollectionElementDailyPlayTime[]>;
  toggleQueue: (id: number) => void;
  moveQueue: (id: number, direction: -1 | 1) => void;
  openWork: (id: number) => void;
  openRoute: (route: string) => void;
  launch: (id: number) => Promise<unknown>;
  openHelp: () => void;
  update: (ids: number[], status?: PlayStatus, liked?: boolean) => Promise<void>;
};
const permissions: Record<string, ExtensionPermission> = {
  "history.read": "history.read", "queue.toggle": "queue.write", "queue.move": "queue.write", "work.open": "work.open", "route.open": "route.open", "help.open": "route.open", "game.launch": "game.launch", "library.update": "library.write", "state.save": "state.write",
};
export async function callExtensionApi(extension: DesignExtension, host: Host, method: unknown, args: unknown, token: unknown): Promise<unknown> {
  if (typeof method !== "string" || !Object.hasOwn(permissions, method) || !extension.permissions.includes(permissions[method])) throw new Error("この操作は拡張に許可されていません。");
  if (method === "history.read") {
    const ids = new Set(host.collection().map(work => work.id));
    return (await host.history()).filter(row => ids.has(row.collectionElementId)).map(row => ({ id: row.collectionElementId, date: row.playDate, seconds: row.playTimeSeconds }));
  }
  if (!host.consumeGesture(token)) throw new Error("変更・起動・移動は画面の操作から実行してください。");
  if (method === "help.open") { host.openHelp(); return null; }
  if (method === "state.save") { saveExtensionState(extension.id, args); return null; }
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("操作の引数を確認してください。");
  const input = args as Record<string, unknown>;
  const workId = () => {
    if (typeof input.id !== "number" || !Number.isSafeInteger(input.id) || !host.collection().some(work => work.id === input.id)) throw new Error("登録済みの作品IDを指定してください。");
    return input.id;
  };
  if (method === "queue.toggle") { host.toggleQueue(workId()); return null; }
  if (method === "queue.move") { if (input.direction !== -1 && input.direction !== 1) throw new Error("移動方向を-1または1で指定してください。"); host.moveQueue(workId(), input.direction); return null; }
  if (method === "work.open") { host.openWork(workId()); return null; }
  if (method === "game.launch") { const id = workId(); if (!host.collection().some(work => work.id === id && (work.exePath || work.lnkPath))) throw new Error("実行ファイルが登録されていません。"); return host.launch(id); }
  if (method === "route.open") {
    if (typeof input.route !== "string" || !["/", "/demo", "/stats", "/settings/play-status", "/settings/shortcut"].includes(input.route)) throw new Error("対応するアプリ画面を指定してください。");
    host.openRoute(input.route); return null;
  }
  if (!Array.isArray(input.ids) || input.ids.length === 0 || input.ids.length > 100 || new Set(input.ids).size !== input.ids.length || input.ids.some(id => typeof id !== "number" || !Number.isSafeInteger(id) || !host.collection().some(work => work.id === id))) throw new Error("登録済みの作品を1〜100件指定してください。");
  if (input.status !== undefined && ![0, 1, 2, 3].includes(input.status as number) || input.liked !== undefined && typeof input.liked !== "boolean" || input.status === undefined && input.liked === undefined) throw new Error("変更する状態・お気に入りを指定してください。");
  await host.update(input.ids as number[], input.status as PlayStatus | undefined, input.liked as boolean | undefined);
  return null;
}
