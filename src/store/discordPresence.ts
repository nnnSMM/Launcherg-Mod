import { get, writable } from "svelte/store";
import { listen } from "@tauri-apps/api/event";
import { manageAsyncCleanup } from "@/lib/asyncCleanup";
import {
  commandDiscordPresenceStatus,
  commandRetryDiscordPresence,
  commandSetDiscordPresenceEnabled,
  type DiscordPresenceStatus,
} from "@/lib/command";
import { getFriendlyErrorMessage } from "@/lib/errors";

type Action = "enable" | "disable" | "retry";
type PresenceState = {
  status?: DiscordPresenceStatus;
  loadFailed: boolean;
  pending: Action | null;
  error: string;
};

const initial: PresenceState = { loadFailed: false, pending: null, error: "" };
let revision = 0;

// Keep pending operations and status in sync when the title bar menu is reopened.
const state = writable<PresenceState>(initial, (set) => {
  set(initial);
  const stop = manageAsyncCleanup(listen("discord-presence-changed", refreshDiscord), () => {});
  void refreshDiscord();
  return () => {
    revision++;
    stop();
  };
});

export const discordPresence = { subscribe: state.subscribe };

export async function refreshDiscord() {
  const request = ++revision;
  try {
    const status = await commandDiscordPresenceStatus();
    if (request === revision) state.update(s => ({ ...s, status, loadFailed: false }));
  } catch {
    if (request === revision) state.update(s => ({ ...s, loadFailed: true }));
  }
}

export async function changeDiscord(action: Action) {
  const { status, pending } = get(state);
  if (pending) return;
  state.update(s => ({ ...s, pending: action, error: "" }));
  try {
    if (action === "retry") {
      await commandRetryDiscordPresence();
    } else {
      const enable = action === "enable";
      await commandSetDiscordPresenceEnabled(enable, status?.revision ?? 0, enable && !!status?.recovery);
    }
  } catch (error) {
    const message = getFriendlyErrorMessage(error, action === "retry"
      ? "Discordとの接続を再試行できませんでした" : "Discord設定を保存できませんでした");
    state.update(s => ({ ...s, error: message }));
  } finally {
    await refreshDiscord();
    state.update(s => ({ ...s, pending: null }));
  }
}
