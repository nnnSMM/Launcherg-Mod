<script context="module" lang="ts">
  let pendingSaves: Promise<void> = Promise.resolve();
</script>

<script lang="ts">
  import { onMount } from "svelte";
  import { listen } from "@tauri-apps/api/event";
  import { backgroundState } from "@/store/background";
  import type { CollectionElement } from "../lib/types";
  import Button from "../components/UI/Button.svelte";
  import Select from "../components/UI/Select.svelte";
  import Input from "../components/UI/Input.svelte";
  import type { Option } from "@/lib/filter";
  import Card from "@/components/UI/Card.svelte";
  import Skeleton from "@/components/UI/Skeleton.svelte";
  import { showErrorToast } from "@/lib/toast";
  import { getFriendlyErrorMessage, reportError } from "@/lib/errors";
  import {
    commandDiscordPresenceStatus,
    commandRetryDiscordPresence,
    commandSetDiscordPresenceEnabled,
    type DiscordPresenceStatus,
    commandGetAllElements,
    commandGetAppSetting,
    commandSetAppSetting,
    commandUpdatePauseShortcutRegistration,
    commandUpdateScreenshotShortcutRegistration,
    commandUpdateShortcutRegistration,
  } from "@/lib/command";

  let games: CollectionElement[] = [];
  let gameOptions: Option<number>[] = [];
  let selectedGameId: number = 0;
  let shortcutKey: string = "";
  let pauseShortcutKey: string = "";
  let screenshotShortcutKey: string = "";
  let isLoading = true;
  let discord: DiscordPresenceStatus | undefined;
  let discordError = "";
  let discordRevision = 0;
  let discordDisposed = false;
  const isPublicDemo = __PUBLIC_DEMO_BUILD__;

  const discordStatusText: Record<DiscordPresenceStatus["connection"], string> = {
    idle: "共有対象の作品なし",
    waitingForGame: "ゲーム本体の起動確認待ち",
    connecting: "Discordに接続中",
    connected: "Discordに接続済み",
    disconnected: "Discordに接続できません",
    rejected: "Discordが接続を拒否しました",
    clearing: "送信停止・Discordの活動を解除中",
    clearUnconfirmed: "送信停止・解除未確認",
    settingsUnavailable: "作品の共有設定を確認できないため送信停止",
  };

  async function refreshDiscord() {
    const revision = ++discordRevision;
    try {
      const status = await commandDiscordPresenceStatus();
      if (!discordDisposed && revision === discordRevision) discord = status;
    } catch {
      if (!discordDisposed && revision === discordRevision) discordError = "Discord設定を読み込めませんでした";
    }
  }

  async function setDiscord(enabled: boolean) {
    const current = discord;
    discordError = "";
    try {
      await commandSetDiscordPresenceEnabled(enabled, current?.revision ?? 0, enabled && !!current?.recovery);
    } catch (error) {
      if (!discordDisposed) discordError = getFriendlyErrorMessage(error, "Discord設定を保存できませんでした");
    }
    if (!discordDisposed) await refreshDiscord();
  }

  async function retryDiscord() {
    discordError = "";
    try { await commandRetryDiscordPresence(); }
    catch { if (!discordDisposed) discordError = "Discordとの接続を再試行できませんでした"; }
  }

  onMount(() => {
    if (isPublicDemo) return;
    let unlisten: (() => void) | undefined;
    void listen("discord-presence-changed", () => void refreshDiscord())
      .then((stop) => { if (discordDisposed) stop(); else unlisten = stop; })
      .catch(() => {});
    void refreshDiscord();
    return () => { discordDisposed = true; unlisten?.(); };
  });

  const AUTO_SAVE_DEBOUNCE_MS = 350;
  type SettingKey =
    | "shortcutGame"
    | "shortcutKey"
    | "pauseShortcutKey"
    | "screenshotShortcutKey";
  type SaveState = "saved" | "saving" | "error";

  let settingsReady = false;
  let savedValues: Record<SettingKey, number | string> = {
    shortcutGame: 0,
    shortcutKey: "",
    pauseShortcutKey: "",
    screenshotShortcutKey: "",
  };
  let saveStates: Record<SettingKey, SaveState> = {
    shortcutGame: "saved",
    shortcutKey: "saved",
    pauseShortcutKey: "saved",
    screenshotShortcutKey: "saved",
  };
  const saveTimers: Partial<Record<SettingKey, ReturnType<typeof setTimeout>>> = {};
  const saveGenerations: Record<SettingKey, number> = {
    shortcutGame: 0,
    shortcutKey: 0,
    pauseShortcutKey: 0,
    screenshotShortcutKey: 0,
  };

  const saveStatusLabel = (state: SaveState) =>
    state === "saving" ? "保存中…" : state === "error" ? "保存に失敗" : "保存済み";

  const setSaveState = (key: SettingKey, state: SaveState) => {
    saveStates = { ...saveStates, [key]: state };
  };

  const getCurrentValue = (key: SettingKey): number | string => {
    switch (key) {
      case "shortcutGame":
        return selectedGameId;
      case "shortcutKey":
        return shortcutKey;
      case "pauseShortcutKey":
        return pauseShortcutKey;
      case "screenshotShortcutKey":
        return screenshotShortcutKey;
    }
  };

  const setCurrentValue = (key: SettingKey, value: number | string) => {
    switch (key) {
      case "shortcutGame":
        selectedGameId = Number(value);
        break;
      case "shortcutKey":
        shortcutKey = String(value);
        break;
      case "pauseShortcutKey":
        pauseShortcutKey = String(value);
        break;
      case "screenshotShortcutKey":
        screenshotShortcutKey = String(value);
        break;
    }
  };

  const saveSetting = async (key: SettingKey, value: number | string) => {
    switch (key) {
      case "shortcutGame":
        await commandSetAppSetting(
          "shortcut_game_id",
          Number(value) === 0 ? null : String(value),
        );
        break;
      case "shortcutKey":
        await commandUpdateShortcutRegistration(String(value) || null);
        break;
      case "pauseShortcutKey":
        await commandUpdatePauseShortcutRegistration(String(value) || null);
        break;
      case "screenshotShortcutKey":
        await commandUpdateScreenshotShortcutRegistration(String(value) || null);
        break;
    }
  };

  const saveErrorMessage: Record<SettingKey, string> = {
    shortcutGame: "ショートカット対象ゲームの保存に失敗しました",
    shortcutKey: "ショートカットキーの保存に失敗しました",
    pauseShortcutKey: "一時停止ショートカットキーの保存に失敗しました",
    screenshotShortcutKey: "スクリーンショット用ショートカットキーの保存に失敗しました",
  };

  const persistSetting = async (
    key: SettingKey,
    value: number | string,
    generation: number,
  ) => {
    try {
      const save = pendingSaves.then(() => saveSetting(key, value));
      pendingSaves = save.catch(() => {});
      await save;
      if (!settingsReady || saveGenerations[key] !== generation) return;
      savedValues = { ...savedValues, [key]: value };
      setSaveState(key, "saved");
    } catch (error) {
      if (settingsReady && saveGenerations[key] !== generation) return;
      reportError(`settings.${key}.save`, error);
      showErrorToast(getFriendlyErrorMessage(error, saveErrorMessage[key]));
      if (!settingsReady) return;
      setCurrentValue(key, savedValues[key]);
      setSaveState(key, "error");
    }
  };

  const scheduleSettingSave = (key: SettingKey) => {
    if (!settingsReady) return;

    const currentValue = getCurrentValue(key);
    if (currentValue === savedValues[key]) {
      if (saveTimers[key]) clearTimeout(saveTimers[key]);
      saveTimers[key] = undefined;
      saveGenerations[key] += 1;
      if (saveStates[key] !== "error") setSaveState(key, "saved");
      return;
    }

    if (saveTimers[key]) clearTimeout(saveTimers[key]);
    const generation = ++saveGenerations[key];
    setSaveState(key, "saving");
    saveTimers[key] = setTimeout(() => {
      saveTimers[key] = undefined;
      void persistSetting(key, currentValue, generation);
    }, AUTO_SAVE_DEBOUNCE_MS);
  };

  onMount(() => {
    backgroundState.set({
      imageUrl: null,
      opacity: 0,
    });
    let disposed = false;

    const loadSettings = async () => {
      try {
        await pendingSaves;
        if (disposed) return;
        const loadedGames: CollectionElement[] = await commandGetAllElements();
        if (disposed) return;
        games = loadedGames;
        gameOptions = [
          { label: "None", value: 0 },
          ...games.map((g) => ({ label: g.gamename, value: g.id })),
        ];

        const savedGameIdStr = await commandGetAppSetting("shortcut_game_id");
        if (disposed) return;
        selectedGameId = savedGameIdStr
          ? parseInt(savedGameIdStr, 10)
          : 0;

        const savedShortcutKey = await commandGetAppSetting("shortcut_key");
        if (disposed) return;
        if (savedShortcutKey) {
          shortcutKey = savedShortcutKey;
        }

        const savedPauseShortcutKey =
          await commandGetAppSetting("pause_shortcut_key");
        if (disposed) return;
        if (savedPauseShortcutKey) {
          pauseShortcutKey = savedPauseShortcutKey;
        }

        const savedScreenshotShortcutKey = await commandGetAppSetting(
          "screenshot_shortcut_key",
        );
        if (disposed) return;
        screenshotShortcutKey =
          savedScreenshotShortcutKey && savedScreenshotShortcutKey !== "F12"
            ? savedScreenshotShortcutKey
            : "F1";
        savedValues = {
          shortcutGame: selectedGameId,
          shortcutKey,
          pauseShortcutKey,
          screenshotShortcutKey,
        };
        settingsReady = true;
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
      (Object.keys(saveTimers) as SettingKey[]).forEach((key) => {
        if (saveTimers[key]) {
          clearTimeout(saveTimers[key]);
          void persistSetting(key, getCurrentValue(key), saveGenerations[key]);
        }
        saveTimers[key] = undefined;
        saveGenerations[key] += 1;
      });
      settingsReady = false;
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

  $: if (settingsReady && selectedGameId !== savedValues.shortcutGame) {
    scheduleSettingSave("shortcutGame");
  }
  $: if (settingsReady && shortcutKey !== savedValues.shortcutKey) {
    scheduleSettingSave("shortcutKey");
  }
  $: if (settingsReady && pauseShortcutKey !== savedValues.pauseShortcutKey) {
    scheduleSettingSave("pauseShortcutKey");
  }
  $: if (
    settingsReady &&
    screenshotShortcutKey !== savedValues.screenshotShortcutKey
  ) {
    scheduleSettingSave("screenshotShortcutKey");
  }
</script>

<div class="shortcut-settings p-4 text-text-primary space-y-4 h-full overflow-y-auto">
  <div class="flex items-center gap-2">
    <div class="i-material-symbols-settings-outline w-6 h-6" />
    <h1 class="text-2xl font-bold">ショートカット設定</h1>
  </div>

  {#if !isPublicDemo}
    <Card className="space-y-2">
      <h2 class="text-lg font-medium">Discordにプレイ中の作品を表示</h2>
      <p class="text-body2">通常作品の自動共有は匿名です。Steam・DMMと出自を確認できない作品は自動では共有しません。一部のストア作品は出自を識別できない場合があります。ゲーム独自のDiscord連携を使う場合は作品ごとに「送信しない」を選んでください。Discord側の活動共有設定は別に適用されます。</p>
      {#if discord}
        {#if !discord.available}<p class="text-body2">このビルドにはDiscordのApplication IDが設定されていません。</p>{/if}
        {#if discord.available && !discord.titleSharing}<p class="text-body2">このビルドでは匿名共有を利用できます。</p>{/if}
        {#if discord.recovery}
          <p role="status" class="text-body2">前回の終了時に設定変更が保存されなかった可能性があります。送信は停止しています。再開前に、各作品のメニューから保存済みの共有設定を確認してください。</p>
        {:else if discord.saveFailed}
          <p role="status" class="text-body2">設定の保存に失敗しました。送信は停止しています。</p>
        {:else if discord.saving}
          <p role="status" class="text-body2">送信停止・設定を保存中</p>
        {:else if discord.guardedWrites}
          <p role="status" class="text-body2">未確定の作品設定があります。対象作品のメニューから設定を確認してください。</p>
        {/if}
        {#if discord.enabled || discord.connection === "clearing" || discord.connection === "clearUnconfirmed"}
          <p role="status" class="text-body2">{discordStatusText[discord.connection]}</p>
        {:else}<p role="status" class="text-body2">共有停止</p>{/if}
        <div class="flex flex-wrap gap-2">
          {#if !discord.enabled || discord.recovery || discord.saveFailed}
            <Button text={discord.recovery ? "設定を確認して再開" : "有効にする"} disabled={!discord.available || discord.saving} on:click={() => void setDiscord(true)} />
          {/if}
          {#if discord.enabled || discord.recovery || discord.saveFailed || discord.saving}
            <Button text={discord.recovery ? "共有をオフのままにする" : "共有を停止"} on:click={() => void setDiscord(false)} />
          {/if}
          {#if ["clearUnconfirmed", "disconnected", "rejected", "settingsUnavailable"].includes(discord.connection)}
            <Button text="再試行" on:click={() => void retryDiscord()} />
          {/if}
        </div>
      {:else}
        <Button text="共有を停止" on:click={() => void setDiscord(false)} />
      {/if}
      {#if discordError}<p role="alert" class="text-body2">{discordError}</p>{/if}
    </Card>
  {/if}

  {#if isLoading}
    <div class="space-y-6" role="status" aria-label="設定を読み込み中">
      <span class="sr-only">設定を読み込み中...</span>
      {#each Array(4) as _}
        <div class="rounded-lg border border-border-primary bg-bg-secondary p-5">
          <div class="mb-4 flex items-center gap-3">
            <Skeleton width="1.25rem" height="1.25rem" />
            <Skeleton width="12rem" height="1.25rem" />
          </div>
          <Skeleton width="92%" height="0.85rem" />
          <Skeleton width="68%" height="0.85rem" className="mt-2" />
          <Skeleton width="100%" height="2rem" className="mt-4" />
        </div>
      {/each}
    </div>
  {:else}
    <div class="shortcut-settings-fields space-y-6">
      <Card className="relative z-20">
        <div class="flex items-center gap-2 mb-2">
          <div class="i-material-symbols-sports-esports-outline w-5 h-5" />
          <h2 class="text-lg font-medium">起動するゲーム</h2>
          <span
            class="ml-auto text-caption text-text-tertiary"
            role="status"
            aria-live="polite"
          >{saveStatusLabel(saveStates.shortcutGame)}</span>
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
        <div class="flex items-center gap-2">
          <div class="min-w-0 flex-1">
            <Input
              bind:value={shortcutKey}
              label="ゲーム起動用ショートカット"
              placeholder="例: Ctrl+Shift+L"
            />
          </div>
          <span
            class="shrink-0 self-end pb-2 text-caption text-text-tertiary"
            role="status"
            aria-live="polite"
          >{saveStatusLabel(saveStates.shortcutKey)}</span>
        </div>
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
          <h2 class="text-lg font-medium">一時停止用ショートカットキー</h2>
        </div>
        <p class="text-sm text-text-secondary mb-4">
          ゲームプレイ時間の計測を一時停止するためのショートカットキーを定義します。ゲームを起動中でも、休憩や離席などで実際にプレイしていない時間がある場合、このショートカットキーで計測を一時停止できます。一時停止すると画面上にオーバーレイが表示され、再開するには画面をクリックするか、再度同じキーを押してください。有効なキーの組み合わせについては、<a
            href="https://tauri.app/v1/api/js/globalshortcut"
            target="_blank"
            class="text-accent-accent hover:underline">Tauriのドキュメント</a
          >を参照してください。
        </p>
        <div class="flex items-center gap-2">
          <div class="min-w-0 flex-1">
            <Input
              bind:value={pauseShortcutKey}
              label="一時停止用ショートカット"
              placeholder="例: Ctrl+Shift+P"
            />
          </div>
          <span
            class="shrink-0 self-end pb-2 text-caption text-text-tertiary"
            role="status"
            aria-live="polite"
          >{saveStatusLabel(saveStates.pauseShortcutKey)}</span>
        </div>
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
        <div class="flex items-center gap-2">
          <div class="min-w-0 flex-1">
            <Input
              bind:value={screenshotShortcutKey}
              label="スクリーンショット用ショートカット"
              placeholder="例: F1"
            />
          </div>
          <span
            class="shrink-0 self-end pb-2 text-caption text-text-tertiary"
            role="status"
            aria-live="polite"
          >{saveStatusLabel(saveStates.screenshotShortcutKey)}</span>
        </div>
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
