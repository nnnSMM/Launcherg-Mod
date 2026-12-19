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
  let showDiscord = false;
  let discordError = "";
  let discordLoadFailed = false;
  let discordPending: "enable" | "disable" | "retry" | null = null;
  let discordCancelled = false;
  let discordRevision = 0;
  let discordDisposed = false;
  const isPublicDemo = __PUBLIC_DEMO_BUILD__;

  const discordStatusText: Record<DiscordPresenceStatus["connection"], string> = {
    idle: "共有対象のゲームを待っています。対象のゲームを起動するとDiscordに接続します。",
    waitingForGame: "ゲーム本体の起動確認待ち",
    connecting: "Discordに接続中",
    connected: "Discordに接続済み",
    disconnected: "Discordに接続できません。デスクトップ版Discordを起動して再試行してください。",
    rejected: "Discordが接続を拒否しました",
    clearing: "送信停止・Discordの活動を解除中",
    clearUnconfirmed: "送信停止・解除未確認",
    settingsUnavailable: "作品の共有設定を確認できないため送信停止",
  };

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
    discordCancelled = false;
    try {
      if (action === "retry") {
        await commandRetryDiscordPresence();
      } else {
        const enable = action === "enable";
        const saved = await commandSetDiscordPresenceEnabled(enable, discord?.revision ?? 0, enable && !!discord?.recovery);
        discordCancelled = saved === false;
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
    <header class="shortcut-heading">
      <h1>{isPublicDemo ? "ショートカット設定" : "設定"}</h1>
      {#if !showDiscord}
      <button type="button" aria-expanded={showHelp} class="guide" on:click={() => showHelp = !showHelp}>
        キーの設定方法 <LibraryIcon name="down" size={16} />
      </button>
      {/if}
    </header>
    {#if !isPublicDemo}
      <div class="settings-switch" role="group" aria-label="設定の種類">
        <button type="button" aria-pressed={!showDiscord} on:click={() => showDiscord = false}>ショートカット</button>
        <button type="button" aria-pressed={showDiscord} on:click={() => showDiscord = true}>Discord連携</button>
      </div>
    {/if}
    {#if showDiscord}
      <section class="discord-settings" aria-label="Discord連携">
        <div class="discord-heading">
          <h2>プレイ中のゲームをDiscordに表示</h2>
          {#if discord && !discordLoadFailed}
            {@const active = discord.available && discord.enabled && !discord.recovery && !discord.saveFailed && !discord.saving}
            <span class:active>{!discord.available ? "利用不可" : active ? "オン" : discord.recovery || discord.saveFailed ? "停止中" : discord.saving ? "保存中" : "オフ"}</span>
          {/if}
        </div>
        {#if discordLoadFailed}
          <p role="alert">Discord設定を読み込めませんでした。</p>
          <Button text="再読み込み" on:click={() => void refreshDiscord()} />
        {:else if !discord}
          <p role="status">設定を読み込んでいます…</p>
        {:else}
          {#if !discord.available}
            <p role="status">このビルドには有効なDiscord Application IDが設定されていないため、共有を開始できません。</p>
            <p>開発環境では LAUNCHERG_DISCORD_APPLICATION_ID を設定してアプリを再ビルドしてください。</p>
          {:else if !discord.enabled && !discord.recovery && !discord.saveFailed && !discord.saving}
            <p>有効にすると、対象のゲームをプレイしている間だけDiscordに活動を表示します。</p>
          {/if}
          {#if discord.saving}
            <p role="status">送信を停止して設定を保存しています…</p>
          {:else if discord.recovery}
            <p role="status">共有内容の変更または前回終了時の保存状態により停止しています。各作品の共有設定を確認してから再開してください。</p>
          {:else if discord.saveFailed}
            <p role="alert">設定の保存に失敗しました。送信は停止しています。</p>
          {:else if discord.guardedWrites}
            <p role="status">未確定の作品設定があります。対象作品のメニューから設定を確認してください。</p>
          {/if}
          {#if discord.connection === "clearing" || discord.connection === "clearUnconfirmed" || (discord.available && discord.enabled && !discord.recovery && !discord.saveFailed && !discord.saving)}
            <p role="status">{discordStatusText[discord.connection]}</p>
          {/if}
        {/if}
        <div class="discord-actions">
          {#if discord && !discordLoadFailed && discord.available && (!discord.enabled || discord.recovery || discord.saveFailed)}
            <Button variant="primary" text={discord.recovery ? "設定を確認して再開" : "有効にする"} disabled={!!discordPending || discord.saving} on:click={() => void changeDiscord("enable")} />
          {/if}
          {#if discordLoadFailed || discord?.enabled || discord?.recovery || discord?.saveFailed || discord?.saving}
            <Button text={discord?.recovery ? "共有をオフのままにする" : "共有を停止"} disabled={!!discordPending} on:click={() => void changeDiscord("disable")} />
          {/if}
          {#if discord?.available && !discordLoadFailed && ["clearUnconfirmed", "disconnected", "rejected", "settingsUnavailable"].includes(discord.connection)}
            <Button text="再試行" disabled={!!discordPending} on:click={() => void changeDiscord("retry")} />
          {/if}
          {#if discordPending && !discord?.saving}
            <p role="status">{discordPending === "enable" ? "確認画面で有効化を承認してください。" : discordPending === "disable" ? "共有を停止しています…" : "再試行しています…"}</p>
          {:else if discordCancelled}
            <p role="status">有効化をキャンセルしました。</p>
          {/if}
        </div>
        {#if discordError}<p role="alert">{discordError}</p>{/if}
        <h3>共有する内容</h3>
        <p>自動共有では作品名を伏せます。Steam・DMMの作品や入手元を判別できない作品は自動共有しません。</p>
        {#if discord?.available && !discord.titleSharing}
          <p>このビルドでは匿名でのみ共有できます。</p>
        {:else if discord?.titleSharing}
          <p>「作品名とアイコンを共有」を選んだゲームは、登録アイコンをCatboxに自動でアップロードします。匿名共有ではアップロードしません。</p>
          <p>画像はURLを知る人なら誰でも閲覧できます。アイコンを変更しても、共有を停止しても、アップロード済みの画像は削除されません。</p>
        {/if}
        <p>作品ごとの設定は、作品詳細の「その他の操作」から「Discordでの共有」を開いて変更できます。ゲーム独自の連携と重複する場合は「送信しない」を選んでください。</p>
        <p>Discord側のアクティビティ共有設定も適用されます。</p>
      </section>
    {:else}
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
        <h2>ゲームの起動</h2>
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
          {#if key === "pauseShortcutKey"}<h2>プレイ中の操作</h2>{/if}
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
    {/if}
  </div>
</div>

<style>
  .discord-heading, .discord-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 12px;
  }
  .settings-switch {
    display: inline-grid;
    grid-template-columns: repeat(2, 1fr);
    margin-top: 18px;
    padding: 3px;
    gap: 2px;
    border: 1px solid var(--color-border-primary);
    border-radius: 9px;
    background: rgb(var(--color-bg-tertiary));
  }
  .settings-switch button {
    padding: 0 14px;
    border-radius: 6px;
    background: transparent;
    font-weight: 600;
    color: rgb(var(--color-text-secondary));
  }
  .settings-switch button[aria-pressed="true"] {
    color: var(--focus);
    background: rgb(var(--color-bg-secondary));
    box-shadow: 0 1px 3px rgb(0 0 0 / 8%);
  }
  .settings-switch button:focus-visible { outline: 2px solid var(--focus); }
  .discord-settings { max-width: 720px; margin-top: 26px; overflow-wrap: anywhere; }
  .discord-heading h2 { font-size: 17px; font-weight: 650; }
  .discord-heading span { font-size: 13px; padding: 2px 10px; border-radius: 12px; background: rgb(var(--color-bg-tertiary)); }
  .discord-heading .active { color: var(--focus); font-weight: 650; }
  .discord-settings p { margin: 8px 0; font-size: 14px; line-height: 1.7; color: rgb(var(--color-text-secondary)); }
  .discord-actions { margin-top: 16px; }
  .discord-settings h3 { margin-top: 24px; padding-top: 20px; border-top: 1px solid var(--color-border-primary); font-weight: 600; }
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
    font-size: 16px;
    font-weight: 650;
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
