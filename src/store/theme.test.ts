import { afterEach, expect, it, vi } from "vitest";

const commands = vi.hoisted(() => ({
  commandGetAppSetting: vi.fn(),
  commandSetAppSetting: vi.fn(),
}));
vi.mock("@/lib/command", () => commands);

const key = "launcherg:confirmed-theme";

afterEach(() => {
  localStorage.removeItem(key);
  vi.resetModules();
  vi.clearAllMocks();
});

it("起動時の明暗は保存済みの設定で確定し、別ウィンドウの変更にも追従する", async () => {
  localStorage.setItem(key, JSON.stringify("light"));
  const { theme } = await import("./theme");
  expect(document.documentElement.dataset.theme).toBe("light");
  commands.commandGetAppSetting.mockResolvedValueOnce(null);
  await theme.initialize();
  expect(theme.value()).toBe("dark");
  localStorage.setItem(key, JSON.stringify("light"));
  theme.onStorage(new StorageEvent("storage", { key }));
  expect(document.documentElement.dataset.theme).toBe("light");
});

it("初期化中にユーザーが選んだテーマを古い応答で上書きしない", async () => {
  const { theme } = await import("./theme");
  let resolve!: (value: string | null) => void;
  commands.commandGetAppSetting.mockReturnValueOnce(new Promise<string | null>((done) => {
    resolve = done;
  }));
  const startup = theme.initialize();
  await vi.waitFor(() => expect(commands.commandGetAppSetting).toHaveBeenCalledOnce());
  await theme.set("light");
  resolve(null);
  await startup;
  expect(theme.value()).toBe("light");
  expect(localStorage.getItem(key)).toBe(JSON.stringify("light"));
});
