<script context="module" lang="ts">
  let pendingSaves: Promise<void> = Promise.resolve();
</script>

<script lang="ts">
  import { onMount } from "svelte";
  import { backgroundState } from "@/store/background";
  import type { CollectionElement } from "../lib/types";
  import Select from "../components/UI/Select.svelte";
  import { collectionElementsToOptions, type Option } from "@/lib/filter";
  import GameArtwork from "@/components/Home/GameArtwork.svelte";
  import LibraryIcon from "@/components/UI/LibraryIcon.svelte";
  import Skeleton from "@/components/UI/Skeleton.svelte";
  import { showErrorToast } from "@/lib/toast";
  import {
    DEFAULT_PLAY_MEMO_TRANSPARENCY,
    PLAY_MEMO_TRANSPARENCY_KEY,
    readPlayMemoTransparency,
  } from "@/lib/playMemoTransparency";
  import { getFriendlyErrorMessage, reportError } from "@/lib/errors";
  import {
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
  let retryLoad: () => void;
  let showHelp = false;
  let width = 0;
  let memoTransparency = readPlayMemoTransparency();

  function setMemoTransparency(value: number) {
    try {
      localStorage.setItem(PLAY_MEMO_TRANSPARENCY_KEY, JSON.stringify(value));
      memoTransparency = value;
    } catch (error) {
      reportError("settings.memoTransparency", error);
      showErrorToast("プレイメモの透明度を保存できませんでした。");
      memoTransparency = readPlayMemoTransparency();
    }
  }

  const AUTO_SAVE_DEBOUNCE_MS = 350;
  type SettingKey =
    | "shortcutGame"
    | "shortcutKey"
    | "pauseShortcutKey"
    | "screenshotShortcutKey"
    | "upscaleShortcutKey"
    | "upscaleModel"
    | "upscaleFps"
    | "memoShortcutKey";
  type SaveState = "saved" | "saving" | "error";
  type KeyAction = Exclude<SettingKey, "shortcutGame" | "upscaleModel" | "upscaleFps">;
  const upscaleModels = [
    { value: "fast", name: "軽量", detail: "GPUの負荷を抑え、操作の遅れを減らします。" },
    { value: "balanced", name: "標準", detail: "文字や線の見やすさと処理速度を両立します。" },
    { value: "quality", name: "高画質", detail: "細い線の再現を優先します。GPUの負荷が高くなります。" },
    { value: "loop", name: "反復", detail: "目標FPSとGPUの処理時間に応じて最大8回まで計算し、完成した画像を一度だけ表示します。" },
  ];
  let upscaleModel = "balanced";
  const frameRates = [30, 60, 75, 90, 120, 144, 165, 240];
  let upscaleFps = 60;
  const actions = [
    { key: "shortcutKey", title: "起動キー", detail: "キーを押すと選択したゲームを起動します。", example: "例: Ctrl+Shift+L" },
    { key: "pauseShortcutKey", title: "計測を一時停止・再開", detail: "計測を止めると画面上部に表示が出ます。同じキーをもう一度押すと再開します。", example: "例: Ctrl+Shift+P" },
    { key: "screenshotShortcutKey", title: "スクリーンショットを撮影", detail: "プレイ中の画面を保存します。", example: "例: F1" },
    { key: "upscaleShortcutKey", title: "リアルタイム超解像", detail: "ウィンドウでプレイ中のゲームを全画面に拡大します。同じキーをもう一度押すか、別のアプリに切り替えると解除します。", example: "例: Ctrl+Shift+U" },
    { key: "memoShortcutKey", title: "プレイメモを開く", detail: "手前のゲームのメモを開き、もう一度押すと閉じます。", example: "例: Ctrl+Shift+M" },
  ] as const;
  let shortcuts: Record<KeyAction, string> = {
    shortcutKey: "",
    pauseShortcutKey: "",
    screenshotShortcutKey: "F1",
    upscaleShortcutKey: "",
    memoShortcutKey: "Ctrl+Shift+M",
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
    upscaleShortcutKey: "",
    upscaleModel: "balanced",
    upscaleFps: 60,
    memoShortcutKey: "",
  };
  let saveStates: Record<SettingKey, SaveState> = {
    shortcutGame: "saved",
    shortcutKey: "saved",
    pauseShortcutKey: "saved",
    screenshotShortcutKey: "saved",
    upscaleShortcutKey: "saved",
    upscaleModel: "saved",
    upscaleFps: "saved",
    memoShortcutKey: "saved",
  };
  const saveTimers: Partial<Record<SettingKey, ReturnType<typeof setTimeout>>> = {};
  const queuedWrites: Partial<Record<SettingKey, number>> = {};
  const saveGenerations: Record<SettingKey, number> = {
    shortcutGame: 0,
    shortcutKey: 0,
    pauseShortcutKey: 0,
    screenshotShortcutKey: 0,
    upscaleShortcutKey: 0,
    upscaleModel: 0,
    upscaleFps: 0,
    memoShortcutKey: 0,
  };

  const setSaveState = (key: SettingKey, state: SaveState) => {
    saveStates = { ...saveStates, [key]: state };
  };

  const getCurrentValue = (key: SettingKey) => {
    if (key === "shortcutGame") return selectedGameId;
    if (key === "upscaleModel") return upscaleModel;
    if (key === "upscaleFps") return upscaleFps;
    return shortcuts[key].trim();
  };

  const setCurrentValue = (key: SettingKey, value: number | string) => {
    if (key === "shortcutGame") selectedGameId = Number(value);
    else if (key === "upscaleModel") upscaleModel = String(value);
    else if (key === "upscaleFps") upscaleFps = Number(value);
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
      case "memoShortcutKey":
        await commandSetAppSetting("memo_shortcut_key", String(value));
        break;
      case "upscaleShortcutKey":
        await commandSetAppSetting("upscale_shortcut_key", String(value));
        break;
      case "upscaleFps":
        await commandSetAppSetting("upscale_fps", String(value));
        break;
      case "upscaleModel":
        await commandSetAppSetting("upscale_model", String(value));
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
    memoShortcutKey: "プレイメモのキーを保存できませんでした",
    upscaleShortcutKey: "超解像のキーを保存できませんでした",
    upscaleModel: "超解像の画質を保存できませんでした",
    upscaleFps: "超解像の目標FPSを保存できませんでした",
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
        const memoKey = await commandGetAppSetting("memo_shortcut_key");
        if (disposed) return;
        shortcuts.memoShortcutKey = memoKey ?? "Ctrl+Shift+M";
        const upscaleKey = await commandGetAppSetting("upscale_shortcut_key");
        if (disposed) return;
        shortcuts.upscaleShortcutKey = upscaleKey ?? "";
        const model = await commandGetAppSetting("upscale_model");
        if (disposed) return;
        upscaleModel = upscaleModels.find(item => item.value === model)?.value ?? "balanced";
        const fps = Number(await commandGetAppSetting("upscale_fps"));
        if (disposed) return;
        upscaleFps = frameRates.includes(fps) ? fps : 60;
        savedValues = {
          shortcutGame: selectedGameId,
          upscaleFps,
          upscaleModel,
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
      <h1>ショートカット設定</h1>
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
          {#if key === "upscaleShortcutKey"}
            <div class="setting">
              <div class="description">
                <h3 id="upscaleQuality">超解像の画質</h3>
                <p>{upscaleModels.find(item => item.value === upscaleModel)?.detail}</p>
              </div>
              {#if isLoading}
                <Skeleton height="40px" />
              {:else}
                <div class="quality" role="group" aria-labelledby="upscaleQuality">
                  {#each upscaleModels as item}
                    <button type="button" aria-pressed={upscaleModel === item.value}
                      on:click={() => {
                        upscaleModel = item.value;
                        scheduleSettingSave("upscaleModel");
                      }}>{item.name}</button>
                  {/each}
                </div>
              {/if}
            </div>
            {#if !isLoading && upscaleModel === "loop"}
              <div class="setting">
                <div class="description">
                  <label for="upscaleFps">超解像の目標FPS</label>
                  <p id="upscaleFpsHelp">低くすると画質を優先します。負荷が高いときは軽いモデルや線形補間に切り替わります。次の全画面化から適用します。</p>
                </div>
                <select id="upscaleFps" aria-describedby="upscaleFpsHelp" value={upscaleFps}
                  on:change={(event) => {
                    upscaleFps = Number(event.currentTarget.value);
                    scheduleSettingSave("upscaleFps");
                  }}>
                  {#each frameRates as fps}
                    <option value={fps}>{fps} FPS</option>
                  {/each}
                </select>
              </div>
            {/if}
          {/if}
        {/each}
        <div class="setting">
          <div class="description">
            <h3><label for="memoTransparency">プレイメモの背景透明度</label></h3>
            <p id="memoTransparencyHelp">右に動かすほどゲーム画面が透けます。文字の濃さは変わりません。</p>
          </div>
          {#if isLoading}
            <Skeleton height="34px" />
          {:else}
            <div class="transparency">
              <input id="memoTransparency" type="range" min="0" max="100" step="1"
                aria-describedby="memoTransparencyHelp" aria-valuetext={memoTransparency + "%"}
                value={memoTransparency}
                on:input={(event) => {
                  setMemoTransparency(event.currentTarget.valueAsNumber);
                  event.currentTarget.valueAsNumber = memoTransparency;
                }} />
              <output for="memoTransparency">{memoTransparency}%</output>
              <button type="button" on:click={() => setMemoTransparency(DEFAULT_PLAY_MEMO_TRANSPARENCY)}>
                初期値に戻す
              </button>
            </div>
          {/if}
        </div>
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
    font-size: 16px;
    font-weight: 650;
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
  #upscaleFps {
    width: 100%;
    padding: 10px 12px;
    border: 1px solid var(--color-border-primary);
    border-radius: 8px;
    background: rgb(var(--color-bg-tertiary));
    color: inherit;
  }
  .quality {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    padding: 3px;
    gap: 3px;
    border-radius: 10px;
    background: rgb(var(--color-bg-tertiary));
  }
  .quality button[aria-pressed="true"] {
    background: rgb(var(--color-bg-secondary));
    color: var(--focus);
    box-shadow: 0 1px 4px rgb(0 0 0 / 12%);
  }
  .transparency { display: flex; gap: 12px; align-items: center; }
  .transparency input { flex: 1; min-width: 0; height: 34px; accent-color: var(--focus); cursor: pointer; }
  .transparency output { min-width: 4ch; text-align: right; font-size: 14px; font-variant-numeric: tabular-nums; }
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
