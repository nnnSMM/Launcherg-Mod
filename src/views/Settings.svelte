<script context="module" lang="ts">
  let pendingSaves: Promise<void> = Promise.resolve();
</script>

<script lang="ts">
  import Button from "@/components/UI/Button.svelte";
  import { onMount } from "svelte";
  import { listen } from "@tauri-apps/api/event";
  import { backgroundState } from "@/store/background";
  import type { CollectionElement } from "../lib/types";
  import Select from "../components/UI/Select.svelte";
  import { collectionElementsToOptions, type Option } from "@/lib/filter";
  import GameArtwork from "@/components/Home/GameArtwork.svelte";
  import LibraryIcon from "@/components/UI/LibraryIcon.svelte";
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
  let isLoading = true;
  let discord: DiscordPresenceStatus | undefined;
  let showDiscordDetails = false;
  let discordError = "";
  let discordLoadFailed = false;
  let discordPending: "enable" | "disable" | "retry" | null = null;
  let discordRevision = 0;
  let discordDisposed = false;
  const isPublicDemo = __PUBLIC_DEMO_BUILD__;

  const discordStatusText: Record<DiscordPresenceStatus["connection"], string> = {
    idle: "ゲームの起動待ち",
    waitingForGame: "ゲームの起動を確認中",
    connecting: "Discordに接続中",
    connected: "Discordに接続済み",
    disconnected: "Discordに接続できません。デスクトップ版Discordを起動して再試行してください。",
    rejected: "Discordが接続を拒否しました",
    clearing: "送信停止・Discordの活動を解除中",
    clearUnconfirmed: "送信停止・解除未確認",
    settingsUnavailable: "作品の共有設定を確認できないため送信停止",
  };

  $: discordActive = discord?.available && discord.enabled && !discordLoadFailed
    && !discord.recovery && !discord.saveFailed && !discord.saving && !discordPending;
  $: discordClearing = discord?.connection === "clearing" || discord?.connection === "clearUnconfirmed";
  $: discordRetryable = discord?.available && (discord.connection === "clearUnconfirmed"
    || (discordActive && ["disconnected", "rejected", "settingsUnavailable"].includes(discord.connection)));

  async function refreshDiscord() {
    const revision = ++discordRevision;
    try {
      const status = await commandDiscordPresenceStatus();
      if (!discordDisposed && revision === discordRevision) {
        discord = status;
        discordLoadFailed = false;
      }
    } catch {
      if (!discordDisposed && revision === discordRevision) discordLoadFailed = true;
    }
  }

  async function changeDiscord(action: "enable" | "disable" | "retry") {
    if (discordPending) return;
    discordPending = action;
    discordError = "";
    try {
      if (action === "retry") {
        await commandRetryDiscordPresence();
      } else {
        const enable = action === "enable";
        await commandSetDiscordPresenceEnabled(enable, discord?.revision ?? 0, enable && !!discord?.recovery);
      }
    } catch (error) {
      discordError = getFriendlyErrorMessage(error, action === "retry"
        ? "Discordとの接続を再試行できませんでした" : "Discord設定を保存できませんでした");
    } finally {
      if (!discordDisposed) await refreshDiscord();
      discordPending = null;
    }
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
  let retryLoad: () => void;
  let showHelp = false;
  let width = 0;

  const AUTO_SAVE_DEBOUNCE_MS = 350;
  type SettingKey =
    | "shortcutGame"
    | "shortcutKey"
    | "pauseShortcutKey"
    | "screenshotShortcutKey";
  type SaveState = "saved" | "saving" | "error";
  type KeyAction = Exclude<SettingKey, "shortcutGame">;
  const actions = [
    { key: "shortcutKey", title: "起動キー", detail: "キーを押すと選択したゲームを起動します。", example: "例: Ctrl+Shift+L" },
    { key: "pauseShortcutKey", title: "計測を一時停止・再開", detail: "同じキーをもう一度押すか、画面をクリックすると再開します。", example: "例: Ctrl+Shift+P" },
    { key: "screenshotShortcutKey", title: "スクリーンショットを撮影", detail: "プレイ中の画面を保存します。初期設定は F1 です。", example: "例: F1" },
  ] as const;
  let shortcuts: Record<KeyAction, string> = {
    shortcutKey: "",
    pauseShortcutKey: "",
    screenshotShortcutKey: "F1",
  };
  let recording: KeyAction | null = null;
  let unsupported = false;
  let hints: Partial<Record<KeyAction, string>> = {};
  const blockedBy: Partial<Record<KeyAction, KeyAction>> = {};
  $: selectedGame = games.find(game => game.id === selectedGameId);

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
  const queuedWrites: Partial<Record<SettingKey, number>> = {};
  const saveGenerations: Record<SettingKey, number> = {
    shortcutGame: 0,
    shortcutKey: 0,
    pauseShortcutKey: 0,
    screenshotShortcutKey: 0,
  };

  const setSaveState = (key: SettingKey, state: SaveState) => {
    saveStates = { ...saveStates, [key]: state };
  };

  const getCurrentValue = (key: SettingKey) =>
    key === "shortcutGame" ? selectedGameId : shortcuts[key].trim();

  const setCurrentValue = (key: SettingKey, value: number | string) => {
    if (key === "shortcutGame") selectedGameId = Number(value);
    else shortcuts[key] = String(value);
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
      queuedWrites[key] = generation;
      const save = pendingSaves.then(() => saveSetting(key, value));
      pendingSaves = save.catch(() => {});
      await save;
      if (!settingsReady) return;
      savedValues = { ...savedValues, [key]: value };
      if (saveGenerations[key] === generation) setSaveState(key, "saved");
      recheckConflicts(key);
    } catch (error) {
      if (settingsReady && saveGenerations[key] !== generation) return;
      reportError(`settings.${key}.save`, error);
      showErrorToast(getFriendlyErrorMessage(error, saveErrorMessage[key]));
      if (!settingsReady) return;
      setCurrentValue(key, savedValues[key]);
      setSaveState(key, "error");
      recheckConflicts(key);
    } finally {
      if (queuedWrites[key] === generation) delete queuedWrites[key];
    }
  };

  const scheduleSettingSave = (key: SettingKey) => {
    if (!settingsReady) return;

    const currentValue = getCurrentValue(key);
    if (currentValue === savedValues[key] && !queuedWrites[key]) {
      if (saveTimers[key]) clearTimeout(saveTimers[key]);
      saveTimers[key] = undefined;
      saveGenerations[key] += 1;
      setSaveState(key, "saved");
      recheckConflicts(key);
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
      isLoading = true;
      try {
        await pendingSaves;
        if (disposed) return;
        const loadedGames: CollectionElement[] = await commandGetAllElements();
        if (disposed) return;
        games = loadedGames;
        gameOptions = [
          { label: "指定なし", value: 0 },
          ...collectionElementsToOptions(games),
        ];

        const savedGameIdStr = await commandGetAppSetting("shortcut_game_id");
        if (disposed) return;
        selectedGameId = Number(savedGameIdStr) || 0;

        const savedShortcutKey = await commandGetAppSetting("shortcut_key");
        if (disposed) return;
        shortcuts.shortcutKey = savedShortcutKey ?? "";

        const savedPauseShortcutKey =
          await commandGetAppSetting("pause_shortcut_key");
        if (disposed) return;
        shortcuts.pauseShortcutKey = savedPauseShortcutKey ?? "";

        const savedScreenshotShortcutKey = await commandGetAppSetting(
          "screenshot_shortcut_key",
        );
        if (disposed) return;
        shortcuts.screenshotShortcutKey =
          savedScreenshotShortcutKey && savedScreenshotShortcutKey !== "F12"
            ? savedScreenshotShortcutKey
            : "F1";
        savedValues = {
          shortcutGame: selectedGameId,
          ...shortcuts,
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

    retryLoad = () => void loadSettings();
    retryLoad();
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

  function recheckConflicts(changed: SettingKey) {
    for (const { key } of actions) {
      if (blockedBy[key] === changed) updateKey(key, shortcuts[key]);
    }
  }

  function updateKey(key: KeyAction, raw: string) {
    delete blockedBy[key];
    shortcuts[key] = raw;
    const value = raw.trim();
    // 修飾キーだけの入力途中で登録を試みると、失敗して入力が巻き戻る。
    if (value.endsWith("+") || /(?:^|\+)(ctrl|control|shift|alt|super|cmd)$/i.test(value)) {
      hints[key] = "組み合わせるキーも入力してください。";
    } else if (key === "screenshotShortcutKey" && (!value || value.toUpperCase() === "F12")) {
      hints[key] = "撮影には F12 以外のキーを指定してください。";
    } else {
      const normalize = (input: string) => input.toLowerCase().split("+").map(part => part.trim()).sort().join("+");
      // 別の欄が未確定なら、登録済みのキーは変更に成功するまで使用中。
      const conflict = value && actions.find(item => item.key !== key && (
        normalize(String(savedValues[item.key])) === normalize(value) ||
        (!hints[item.key] && normalize(shortcuts[item.key]) === normalize(value))
      ));
      if (conflict) blockedBy[key] = conflict.key;
      hints[key] = conflict ? "「" + conflict.title + "」と同じキーです。" : "";
    }
    if (hints[key]) {
      clearTimeout(saveTimers[key]);
      saveTimers[key] = undefined;
      saveGenerations[key] += 1;
      setSaveState(key, "saved");
      return;
    }
    scheduleSettingSave(key);
  }

  function capture(event: KeyboardEvent, key: KeyAction) {
    if (recording !== key) return;
    if (event.key === "Tab") {
      recording = null;
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (event.isComposing || event.repeat) return;
    if (event.key === "Escape") {
      recording = null;
      return;
    }
    if (["Alt", "Control", "Shift", "Meta", "AltGraph"].includes(event.key)) return;
    const code = event.code || event.key;
    const main = code.replace(/^Key([A-Z])$/, "$1").replace(/^Digit([0-9])$/, "$1");
    if (!/^(?:[A-Z0-9]|F(?:[1-9]|1[0-9]|2[0-4])|Space|Enter|Pause|Home|End|PageUp|PageDown|Arrow(?:Up|Down|Left|Right)|Numpad[0-9])$/i.test(main)) {
      unsupported = true;
      return;
    }
    const parts = [event.ctrlKey && "Ctrl", event.altKey && "Alt", event.shiftKey && "Shift", event.metaKey && "Super", main];
    recording = null;
    updateKey(key, parts.filter(Boolean).join("+"));
  }
</script>

<div class="shortcut-settings p-4 text-text-primary h-full overflow-y-auto">
  <div class="shortcut-content" bind:clientWidth={width} class:compact={width < 650}>
    {#if !isPublicDemo}
      <h1>設定</h1>
      <section class="discord-settings" aria-label="Discord連携">
        <div class="discord-row">
          <div class="discord-heading">
            <h2><span class="i-iconoir-discord" aria-hidden="true"></span>Discord連携</h2>
            <button type="button" class="guide" aria-expanded={showDiscordDetails} on:click={() => showDiscordDetails = !showDiscordDetails}>
              共有の詳細 <LibraryIcon name="down" size={16} />
            </button>
          </div>
          <p id="discord-scope">プレイ中の作品名・表紙・経過時間を共有します。</p>
          {#if discord && discordActive && !discordClearing && !discordRetryable}
            <span class="connection" class:connected={discord.connection === "connected"} role="status">{discordStatusText[discord.connection]}</span>
          {/if}
          <div class="discord-controls" class:paused={discord?.recovery || discord?.saveFailed}>
            {#if discordLoadFailed}
              <Button text="再読み込み" on:click={() => void refreshDiscord()} />
            {:else if !discord}
              <Skeleton width="72px" height="22px" />
            {:else if discord.recovery || discord.saveFailed}
              <div class="discord-actions">
                {#if discord.available}
                  <Button text="共有を再開" disabled={!!discordPending || discord.saving} on:click={() => void changeDiscord("enable")} />
                {/if}
                <Button text="オフにする" disabled={!!discordPending} on:click={() => void changeDiscord("disable")} />
              </div>
            {:else if discord.available || discord.enabled}
              <button type="button" class="discord-switch" role="switch" aria-label="Discord連携"
                aria-checked={discord.enabled} aria-describedby="discord-scope"
                disabled={!!discordPending || discord.saving}
                on:click={() => void changeDiscord(discord?.enabled ? "disable" : "enable")}>
                {discord.enabled ? "オン" : "オフ"}
                <span aria-hidden="true"></span>
              </button>
            {/if}
          </div>
        </div>
        {#if showDiscordDetails}
          <div class="instructions">
            <p>Steam・DMMや今後追加するゲームも対象です。作品ページの歯車 →「Discord連携」で、作品ごとに「匿名で共有」「送信しない」を選べます。</p>
            <p>表紙にはカタログの画像URLを使います。PC内の画像は送信しません。表紙の内容は自動判定されません。</p>
          </div>
        {/if}
        {#if discordLoadFailed}
          <div class="discord-actions">
            <p role="alert">Discord設定を読み込めませんでした。</p>
            <Button text="共有を停止" disabled={!!discordPending} on:click={() => void changeDiscord("disable")} />
          </div>
        {:else if discord}
          {#if !discord.available}
            <p role="status">DiscordのApplication IDが未設定または無効です。</p>
          {/if}
          {#if discord.saving || discordPending}
            <p role="status">{discordPending === "retry" ? "再試行中…" : "保存中…"}</p>
          {:else if discord.recovery}
            <p role="status">前回の設定を確認できなかったため、共有を停止しています。</p>
          {:else if discord.saveFailed}
            <p role="alert">設定の保存に失敗しました。共有を停止しています。</p>
          {:else if discord.guardedWrites}
            <p role="status">未確定の作品設定があります。対象作品のメニューから設定を確認してください。</p>
          {/if}
          {#if discordClearing || discordRetryable}
            <div class="discord-actions">
              <p role="status">{discordStatusText[discord.connection]}</p>
              {#if discordRetryable}
                <Button text="再試行" disabled={!!discordPending} on:click={() => void changeDiscord("retry")} />
              {/if}
            </div>
          {/if}
        {/if}
        {#if discordError}<p role="alert">{discordError}</p>{/if}
      </section>
    {/if}
    <header class="shortcut-heading">
      {#if isPublicDemo}<h1>ショートカット設定</h1>{:else}<h2><LibraryIcon name="keyboard" size={20} />ショートカット</h2>{/if}
      <button type="button" aria-expanded={showHelp} class="guide" on:click={() => showHelp = !showHelp}>
        キーの設定方法 <LibraryIcon name="down" size={16} />
      </button>
    </header>
    {#if showHelp}
      <div class="instructions">
        <p>「キーを入力」を選び、使いたい組み合わせを押します。<kbd>Esc</kbd> で中止できます。</p>
        <p>直接入力する場合は <kbd>Ctrl+Shift+L</kbd> のように、キーを半角の + でつなぎます。</p>
        <p>ほかのアプリで使用中のキーは登録できない場合があります。</p>
      </div>
    {/if}

    {#if !isLoading && !settingsReady}
      <div class="load-error" role="alert">
        設定を読み込めませんでした。
        <button type="button" on:click={retryLoad}>再読み込み</button>
      </div>
    {:else}
      <div class="shortcut-settings-fields" aria-busy={isLoading}>
        {#if isPublicDemo}<h2>ゲームの起動</h2>{/if}
        <div class="setting">
          <div class="description">
            <h3>起動するゲーム</h3>
            <p>「指定なし」でゲームの起動を無効にできます。</p>
          </div>
          {#if isLoading}
            <Skeleton height="66px" />
          {:else}
          <div class="game">
            <Select
              options={gameOptions}
              bind:value={selectedGameId}
              title="ゲームを選択"
              enableFilter
              showSelectedCheck
              filterPlaceholder="タイトル・ブランドで検索"
              on:select={() => scheduleSettingSave("shortcutGame")}
              let:open
            >
              <button type="button" class="ui-select" aria-expanded={open}
                aria-label={"起動するゲームを選択　" + (selectedGame?.gamename ?? "指定なし")}>
                {#if selectedGame}
                  <span class="art"><GameArtwork game={selectedGame} /></span>
                  <span class="identity">
                    <strong>{selectedGame.gamename}</strong>
                    {#if selectedGame.brandname}<span>{selectedGame.brandname}</span>{/if}
                  </span>
                {:else}
                  <span class="identity">{selectedGameId ? "ゲームを選び直してください" : "指定なし"}</span>
                {/if}
                <LibraryIcon name="down" />
              </button>
            </Select>
            {#if saveStates.shortcutGame === "error"}<div class="hint" role="alert">ゲームの変更を保存できませんでした。</div>{/if}
          </div>
          {/if}
        </div>
        {#each actions as action (action.key)}
          {@const key = action.key}
          {@const reset = key === "screenshotShortcutKey"}
          {@const waiting = recording === key}
          {#if isPublicDemo && key === "pauseShortcutKey"}<h2>プレイ中の操作</h2>{/if}
          <div class="setting">
            <div class="description">
              <h3>{#if isLoading}{action.title}{:else}<label for={key}>{action.title}</label>{/if}</h3>
              <p>{action.detail}</p>
            </div>
            {#if isLoading}
              <div class="key-row pending">
                <Skeleton height="100%" />
                <Skeleton height="100%" />
              </div>
            {:else}
            <div class="controls">
              <div class="key-row" class:waiting>
                <div class="shortcut-input">
                  <input
                    id={key}
                    type="text"
                    value={shortcuts[key]}
                    placeholder={action.example}
                    autocomplete="off"
                    spellcheck="false"
                    aria-invalid={!!hints[key]}
                    aria-describedby={hints[key] ? key + "-hint" : undefined}
                    on:input={(event) => updateKey(key, event.currentTarget.value)}
                    on:keydown={(event) => {
                      if (event.key === "Escape" && !event.isComposing) {
                        event.preventDefault();
                        event.stopPropagation();
                        updateKey(key, String(savedValues[key]));
                      }
                    }}
                  />
                  {#if shortcuts[key] !== (reset ? "F1" : "")}
                    <button class="clear-key" type="button"
                      aria-label={action.title + (reset ? "を初期設定に戻す" : "の割り当てを解除")}
                      title={reset ? "F1 に戻す" : "割り当てを解除"}
                      on:click={(event) => {
                        const input = event.currentTarget.previousElementSibling;
                        if (input instanceof HTMLInputElement) input.focus();
                        updateKey(key, reset ? "F1" : "");
                      }}>
                      {#if reset}
                        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                          <path d="M2.5 2.5v4h4 M2.8 6.5a5.5 5.5 0 1 1 .5 4.4" />
                        </svg>
                      {:else}
                        <LibraryIcon name="close" size={16} />
                      {/if}
                    </button>
                  {/if}
                </div>
                <button class="capture" type="button" aria-pressed={waiting} aria-label={action.title + "のキーを入力"}
                  on:keydown={(event) => capture(event, key)}
                  on:click={(event) => {
                    event.currentTarget.focus({ preventScroll: true });
                    unsupported = false;
                    recording = waiting ? null : key;
                  }}
                  on:blur={() => recording = null}>
                  <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
                    <rect x="1.5" y="4" width="17" height="12" rx="2.4" />
                    <path d="M5 7h.1M8.3 7h.1M11.6 7h.1M15 7h.1M5 10h.1M8.3 10h.1M11.6 10h.1M15 10h.1M7 13h6" />
                  </svg>
                  {waiting ? "キャンセル" : "キーを入力"}
                </button>
              </div>
              {#if waiting}
                <div class="hint" role="status">
                  {unsupported ? "このキーは直接入力してください。" : "キーを押してください。"}Esc で中止します。
                </div>
              {:else if hints[key]}
                <div class="hint" id={key + "-hint"} role="status">{hints[key]} <button type="button" on:click={() => updateKey(key, String(savedValues[key]))}>元に戻す</button></div>
              {:else if saveStates[key] === "error"}
                <div class="hint" role="alert">保存できなかったため、元のキーに戻しました。</div>
              {/if}
            </div>
            {/if}
          </div>
        {/each}
        <div class="save-state" role="status" aria-label={isLoading ? "設定を読み込み中" : undefined}>
          {#if isLoading}設定を読み込み中…
          {:else if Object.values(saveStates).includes("saving")}保存中…
          {:else if Object.values(hints).some(Boolean) || Object.values(saveStates).includes("error")}保存されていない変更があります
          {:else}変更は自動で保存されます{/if}
        </div>
      </div>
    {/if}
  </div>
</div>

<style>
  .discord-settings {
    margin: 16px 0 24px;
    padding: 14px 18px 18px;
    border: 1px solid var(--color-border-primary);
    border-radius: 10px;
    background: rgb(var(--color-bg-secondary));
    overflow-wrap: anywhere;
  }
  .discord-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto auto;
    align-items: center;
    column-gap: 18px;
    row-gap: 4px;
  }
  .discord-heading, .discord-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 12px;
  }
  .discord-controls { grid-column: 3; grid-row: 1 / 3; }
  #discord-scope { grid-column: 1; color: var(--hint-color); font-size: 13px; line-height: 1.65; }
  .connection {
    grid-column: 2;
    grid-row: 1 / 3;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: 13px;
    color: rgb(var(--color-text-secondary));
  }
  .connection::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: var(--hint-color); }
  .connection.connected::before { background: rgb(var(--color-accent-success)); }
  .compact .discord-row { grid-template-columns: minmax(0, 1fr) auto; column-gap: 6px; }
  .compact .discord-controls { grid-column: 2; grid-row: 1; }
  .compact .discord-controls.paused, .compact #discord-scope, .compact .connection { grid-column: 1 / -1; grid-row: auto; }
  .compact .discord-heading { column-gap: 4px; }
  .compact .discord-settings { padding: 12px; }
  .compact .discord-row .guide, .compact .discord-switch { padding-inline: 2px; }
  .discord-settings .instructions { border: 0; border-top: 1px solid var(--color-border-primary); padding: 8px 0 0; }
  .discord-settings [role="status"], .discord-settings [role="alert"] {
    margin-top: 6px;
    font-size: 13px;
    color: rgb(var(--color-text-secondary));
  }
  .discord-switch { flex-shrink: 0; background: transparent; padding-inline: 6px; gap: 10px; }
  .discord-switch:focus-visible { outline: 2px solid var(--focus); }
  .discord-switch:disabled { opacity: .65; cursor: wait; }
  .discord-switch span {
    box-sizing: border-box;
    display: block;
    width: 38px;
    padding: 3px;
    border-radius: 12px;
    background: rgb(var(--color-text-tertiary));
  }
  .discord-switch span::before {
    content: "";
    display: block;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: white;
    box-shadow: 0 1px 3px rgb(0 0 0 / 20%);
  }
  .discord-switch[aria-checked="true"] span { background: var(--focus); }
  .discord-switch[aria-checked="true"] span::before { transform: translateX(16px); }
  h2 { display: flex; align-items: center; gap: 8px; font-size: 16px; font-weight: 650; }
  .i-iconoir-discord { font-size: 21px; color: var(--focus); }
  .discord-settings + .shortcut-heading { padding-bottom: 8px; border-bottom: 1px solid var(--color-border-primary); }
  .shortcut-content {
    --hint-color: rgb(var(--color-text-tertiary));
    --focus: var(--highlight, rgb(var(--color-text-link)));
    max-width: 1060px;
    margin-inline: auto;
    padding-bottom: 28px;
  }
  .shortcut-heading {
    display: flex;
    gap: 8px 16px;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
  }
  h1 { font-size: 20px; font-weight: 650; line-height: 1.5; letter-spacing: -.025em; }
  .shortcut-settings-fields h2 {
    margin-top: 30px;
    padding-bottom: 12px;
    border-bottom: 1px solid var(--color-border-primary);
  }
  .setting {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(350px, 1.1fr);
    gap: 14px clamp(24px, 4vw, 72px);
    align-items: center;
    padding: 22px 0;
  }
  .setting + .setting { border-top: 1px solid var(--color-border-primary); }
  h3 { font-size: 15px; line-height: 1.55; font-weight: 600; }
  .description p, .instructions p {
    margin: 4px 0 0;
    color: var(--hint-color);
    font-size: 13px;
    line-height: 1.65;
  }
  .game, .controls { min-width: 0; }
  .game :global(.inline-block) { width: 100%; }
  button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 34px;
    gap: 7px;
    border-radius: 7px;
    padding-inline: 10px;
    background: rgb(var(--color-bg-tertiary));
    font-size: 13px;
    font-weight: 550;
    color: rgb(var(--color-text-secondary));
  }
  button:hover { background: rgb(var(--color-bg-button-hover)); color: rgb(var(--color-text-primary)); }
  .ui-select, .shortcut-input {
    width: 100%;
    padding: 0;
    border: 1px solid var(--color-border-primary);
    border-radius: 7px;
    background: rgb(var(--color-bg-secondary));
    display: flex;
    align-items: center;
    min-width: 0;
  }
  .ui-select { height: 66px; padding: 8px 14px 8px 10px; gap: 12px; text-align: left; }
  .ui-select:hover, .ui-select[aria-expanded="true"] { background: rgb(var(--color-bg-tertiary)); }
  .identity { flex: 1; min-width: 0; font-size: 14px; }
  .identity strong, .identity span { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .identity strong { font-weight: 600; color: rgb(var(--color-text-primary)); }
  .identity span { font-size: 12px; font-weight: 400; color: var(--hint-color); margin-top: 2px; }
  .art { width: 66px; height: 46px; flex-shrink: 0; border-radius: 4px; overflow: hidden; }
  .key-row { display: flex; align-items: stretch; gap: 10px; }
  .key-row.pending { display: grid; grid-template-columns: minmax(0, 1fr) 112px; height: 40px; }
  .compact .key-row.pending { grid-template-columns: minmax(0, 1fr) min(75px, 48%); height: 44px; }
  .capture { flex: none; min-width: 112px; }
  .shortcut-input input {
    flex: 1;
    min-width: 0;
    padding: 0 12px;
    border: 0;
    height: 38px;
    color: rgb(var(--color-text-primary));
    background: transparent;
    font: inherit;
    font-size: 14px;
  }
  .shortcut-input input::placeholder { color: var(--hint-color); }
  .shortcut-input:focus-within { border-color: var(--focus); }
  .shortcut-input input:focus { outline: none; }
  .clear-key { background: transparent; padding: 0; width: 30px; min-height: 30px; margin-right: 4px; color: var(--hint-color); }
  .guide, .hint button { color: var(--focus); background: transparent; font-size: 13px; }
  .guide { padding: 6px 8px; gap: 5px; }
  .guide[aria-expanded="true"] :global(svg) { transform: rotate(180deg); }
  .guide:hover, .hint button:hover { background: rgb(var(--color-bg-tertiary)); }
  .instructions { margin-top: 16px; border-left: 2px solid var(--focus); padding-left: 16px; }
  kbd { color: rgb(var(--color-text-secondary)); font: inherit; font-weight: 600; }
  .hint, .save-state { font-size: 13px; line-height: 1.5; color: var(--hint-color); }
  .hint { margin-top: 8px; }
  .hint button { padding: 0 5px; min-height: 26px; }
  .save-state { border-top: 1px solid var(--color-border-primary); padding-top: 18px; }
  .waiting + .hint { color: var(--focus); }
  .capture[aria-pressed="true"] { color: var(--focus); background: var(--selection, rgb(var(--color-bg-tertiary))); }
  .load-error { padding-block: 42px; display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
  .compact .setting { grid-template-columns: minmax(0, 1fr); padding-block: 17px; }
  .compact .capture { min-width: 0; padding-inline: 10px; }
  .compact .capture svg { display: none; }
  .compact .shortcut-settings-fields h2 { margin-top: 22px; }
  .compact .shortcut-input input { height: 42px; }
</style>
