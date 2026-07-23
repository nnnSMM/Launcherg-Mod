<script lang="ts">
  import { onMount } from "svelte";
  import { invoke } from "@tauri-apps/api/core";
  import { backgroundState } from "@/store/background";
  import type { CollectionElement } from "../lib/types";
  import Button from "../components/UI/Button.svelte";
  import Select from "../components/UI/Select.svelte";
  import Input from "../components/UI/Input.svelte";
  import type { Option } from "@/lib/filter";
  import Card from "@/components/UI/Card.svelte";
  import { showErrorToast } from "@/lib/toast";
  import { getFriendlyErrorMessage, reportError } from "@/lib/errors";

  let games: CollectionElement[] = [];
  let gameOptions: Option<number>[] = [];
  let selectedGameId: number = 0;
  let shortcutKey: string = "";
  let pauseShortcutKey: string = "";
  let screenshotShortcutKey: string = "";
  let isLoading = true;

  onMount(() => {
    backgroundState.set({
      imageUrl: null,
      opacity: 0,
    });
    let disposed = false;

    const loadSettings = async () => {
      try {
        const loadedGames: CollectionElement[] =
          await invoke("get_all_elements");
        if (disposed) return;
        games = loadedGames;
        gameOptions = [
          { label: "None", value: 0 },
          ...games.map((g) => ({ label: g.gamename, value: g.id })),
        ];

        const savedGameIdStr = await invoke<string>("get_app_setting", {
          key: "shortcut_game_id",
        });
        if (disposed) return;
        selectedGameId = savedGameIdStr
          ? parseInt(savedGameIdStr, 10)
          : 0;

        const savedShortcutKey = await invoke<string>("get_app_setting", {
          key: "shortcut_key",
        });
        if (disposed) return;
        if (savedShortcutKey) {
          shortcutKey = savedShortcutKey;
        }

        const savedPauseShortcutKey = await invoke<string>("get_app_setting", {
          key: "pause_shortcut_key",
        });
        if (disposed) return;
        if (savedPauseShortcutKey) {
          pauseShortcutKey = savedPauseShortcutKey;
        }

        const savedScreenshotShortcutKey = await invoke<string>(
          "get_app_setting",
          {
            key: "screenshot_shortcut_key",
          },
        );
        if (disposed) return;
        screenshotShortcutKey =
          savedScreenshotShortcutKey && savedScreenshotShortcutKey !== "F12"
            ? savedScreenshotShortcutKey
            : "F1";
      } catch (error) {
        if (disposed) return;
        reportError("settings.load", error);
        showErrorToast(
          getFriendlyErrorMessage(error, "設定の読み込みに失敗しました"),
        );
      } finally {
        if (!disposed) {
          isLoading = false;
        }
      }
    };

    void loadSettings();
    return () => {
      disposed = true;
    };
  });

  function toggleModifier(
    currentValue: string,
    modifier: "Ctrl" | "Alt" | "Shift",
  ): string {
    let parts = currentValue.split("+").map((p) => p.trim());
    parts = parts.filter((p) => p !== "");

    if (parts.includes(modifier)) {
      parts = parts.filter((p) => p !== modifier);
    } else {
      parts.push(modifier);
    }

    const order: Record<string, number> = { Ctrl: 0, Alt: 1, Shift: 2 };
    parts.sort((a, b) => {
      const orderA = order[a] ?? 3;
      const orderB = order[b] ?? 3;
      return orderA - orderB;
    });

    return parts.join("+");
  }

  async function updateShortcutGame() {
    if (isLoading) return;
    try {
      const gameIdToSave =
        selectedGameId === 0 ? null : selectedGameId.toString();
      await invoke("set_app_setting", {
        key: "shortcut_game_id",
        value: gameIdToSave,
      });
    } catch (error) {
      reportError("settings.shortcutGame.save", error);
      showErrorToast(getFriendlyErrorMessage(error, "ショートカット対象ゲームの保存に失敗しました"));
    }
  }

  async function updateShortcutKey() {
    if (isLoading) return;
    try {
      const keyToSave = shortcutKey === "" ? null : shortcutKey;
      await invoke("update_shortcut_registration", {
        newShortcutKey: keyToSave,
      });
    } catch (error) {
      reportError("settings.shortcutKey.save", error);
      showErrorToast(getFriendlyErrorMessage(error, "ショートカットキーの保存に失敗しました"));
    }
  }

  async function updatePauseShortcutKey() {
    if (isLoading) return;
    try {
      const pauseKeyToSave = pauseShortcutKey === "" ? null : pauseShortcutKey;
      await invoke("update_pause_shortcut_registration", {
        newShortcutKey: pauseKeyToSave,
      });
    } catch (error) {
      reportError("settings.pauseShortcutKey.save", error);
      showErrorToast(getFriendlyErrorMessage(error, "一時停止ショートカットキーの保存に失敗しました"));
    }
  }

  async function updateScreenshotShortcutKey() {
    if (isLoading) return;
    try {
      const keyToSave = screenshotShortcutKey === "" ? null : screenshotShortcutKey;
      await invoke("update_screenshot_shortcut_registration", {
        newShortcutKey: keyToSave,
      });
    } catch (error) {
      reportError("settings.screenshotShortcutKey.save", error);
      showErrorToast(getFriendlyErrorMessage(error, "スクリーンショット用ショートカットキーの保存に失敗しました"));
    }
  }

  // Reactive auto-save
  $: selectedGameId, updateShortcutGame();
  $: shortcutKey, updateShortcutKey();
  $: pauseShortcutKey, updatePauseShortcutKey();
  $: screenshotShortcutKey, updateScreenshotShortcutKey();
</script>

<div class="p-4 text-text-primary space-y-4 h-full overflow-y-auto">
  <div class="flex items-center gap-2">
    <div class="i-material-symbols-settings-outline w-6 h-6" />
    <h1 class="text-2xl font-bold">ショートカット設定</h1>
  </div>

  {#if isLoading}
    <p>設定を読み込み中...</p>
  {:else}
    <div class="space-y-6">
      <Card className="relative z-20">
        <div class="flex items-center gap-2 mb-2">
          <div class="i-material-symbols-sports-esports-outline w-5 h-5" />
          <h2 class="text-lg font-medium">起動するゲーム</h2>
        </div>
        <p class="text-sm text-text-secondary mb-4">
          ショートカットで起動するゲームを選択してください。「None」を選択すると、ショートカットは無効になります。
        </p>
        <Select
          options={gameOptions}
          bind:value={selectedGameId}
          title="ゲームを選択"
          enableFilter={true}
          filterPlaceholder="ゲームを検索..."
          buttonBorderless
        />
      </Card>

      <Card className="relative z-10">
        <div class="flex items-center gap-2 mb-2">
          <div class="i-material-symbols-keyboard-outline w-5 h-5" />
          <h2 class="text-lg font-medium">ゲーム起動用ショートカットキー</h2>
        </div>
        <p class="text-sm text-text-secondary mb-4">
          ゲームを起動するためのショートカットキーを定義します。有効なキーの組み合わせについては、<a
            href="https://tauri.app/v1/api/js/globalshortcut"
            target="_blank"
            class="text-accent-accent hover:underline">Tauriのドキュメント</a
          >を参照してください。
        </p>
        <Input bind:value={shortcutKey} placeholder="例: Ctrl+Shift+L" />
        <div class="flex gap-2 mt-2">
          <Button
            text="Ctrl"
            borderless
            on:click={() => (shortcutKey = toggleModifier(shortcutKey, "Ctrl"))}
          />
          <Button
            text="Alt"
            borderless
            on:click={() => (shortcutKey = toggleModifier(shortcutKey, "Alt"))}
          />
          <Button
            text="Shift"
            borderless
            on:click={() =>
              (shortcutKey = toggleModifier(shortcutKey, "Shift"))}
          />
        </div>
      </Card>

      <Card className="relative z-0">
        <div class="flex items-center gap-2 mb-2">
          <div class="i-material-symbols-pause-circle-outline w-5 h-5" />
          <h2 class="text-lg font-medium">Pause用ショートカットキー</h2>
        </div>
        <p class="text-sm text-text-secondary mb-4">
          ゲームプレイ時間の計測を一時停止するためのショートカットキーを定義します。ゲームを起動中でも、休憩や離席などで実際にプレイしていない時間がある場合、このショートカットキーで計測を一時停止できます。一時停止すると画面上にオーバーレイが表示され、再開するには画面をクリックするか、再度同じキーを押してください。有効なキーの組み合わせについては、<a
            href="https://tauri.app/v1/api/js/globalshortcut"
            target="_blank"
            class="text-accent-accent hover:underline">Tauriのドキュメント</a
          >を参照してください。
        </p>
        <Input bind:value={pauseShortcutKey} placeholder="例: Ctrl+Shift+P" />
        <div class="flex gap-2 mt-2">
          <Button
            text="Ctrl"
            borderless
            on:click={() =>
              (pauseShortcutKey = toggleModifier(pauseShortcutKey, "Ctrl"))}
          />
          <Button
            text="Alt"
            borderless
            on:click={() =>
              (pauseShortcutKey = toggleModifier(pauseShortcutKey, "Alt"))}
          />
          <Button
            text="Shift"
            borderless
            on:click={() =>
              (pauseShortcutKey = toggleModifier(pauseShortcutKey, "Shift"))}
          />
        </div>
      </Card>

      <Card className="relative z-0">
        <div class="flex items-center gap-2 mb-2">
          <div class="i-material-symbols-image-outline w-5 h-5" />
          <h2 class="text-lg font-medium">スクリーンショット撮影用ショートカットキー</h2>
        </div>
        <p class="text-sm text-text-secondary mb-4">
          ゲームプレイ中にスクリーンショットを撮影するためのショートカットキーを定義します。有効なキーの組み合わせについては、<a
            href="https://tauri.app/v1/api/js/globalshortcut"
            target="_blank"
            class="text-accent-accent hover:underline">Tauriのドキュメント</a
          >を参照してください。
        </p>
        <Input bind:value={screenshotShortcutKey} placeholder="例: F1" />
        <div class="flex gap-2 mt-2">
          <Button
            text="Ctrl"
            borderless
            on:click={() =>
              (screenshotShortcutKey = toggleModifier(screenshotShortcutKey, "Ctrl"))}
          />
          <Button
            text="Alt"
            borderless
            on:click={() =>
              (screenshotShortcutKey = toggleModifier(screenshotShortcutKey, "Alt"))}
          />
          <Button
            text="Shift"
            borderless
            on:click={() =>
              (screenshotShortcutKey = toggleModifier(screenshotShortcutKey, "Shift"))}
          />
        </div>
      </Card>

    </div>
  {/if}
</div>
