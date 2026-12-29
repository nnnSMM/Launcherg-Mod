<script lang="ts">
  import { createEventDispatcher, onDestroy } from "svelte";
  import Button from "@/components/UI/Button.svelte";
  import Modal from "@/components/UI/Modal.svelte";
  import { commandGetAppSetting, commandSetAppSetting, commandStartGameUpscale, commandUpscaleGeneration } from "@/lib/command";
  import { getErrorDetail, reportError, trackingNotice } from "@/lib/errors";
  import { findModel, frameRates, readUpscaleProfile, upscaleGameKey, upscaleModels } from "@/lib/upscale";

  export let gameId: number;
  export let gameName: string;
  export let sessionId: string | undefined = undefined;
  export let launching = false;
  export let uncertain = false;

  const dispatch = createEventDispatcher<{ close: void; play: void }>();
  const key = upscaleGameKey(gameId);
  let profile: ReturnType<typeof readUpscaleProfile> | undefined;
  let shortcut: string | null = null;
  let error = "";
  let busy = false;
  let disposed = false;
  let countdown = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  let timerSession: string | undefined;
  let deadline = 0;
  $: model = findModel(profile?.model) ?? profile?.common;
  $: locked = busy || countdown > 0;
  $: if (countdown && timerSession !== sessionId) cancelTimer("プレイ状況が変わったため、タイマーを中止しました。");

  function cancelTimer(message = "") {
    clearInterval(timer);
    countdown = 0;
    error = message;
  }

  onDestroy(() => {
    disposed = true;
    clearInterval(timer);
  });

  async function load() {
    error = "";
    try {
      const [raw, common, fps, hotkey] = await Promise.all(
        [key, "upscale_model", "upscale_fps", "upscale_shortcut_key"].map(name => commandGetAppSetting(name)),
      );
      if (disposed) return;
      profile = readUpscaleProfile(raw, common, fps);
      shortcut = hotkey;
    } catch (reason) {
      reportError("upscale.load", reason);
      error = "設定を読み込めませんでした。";
    }
  }
  void load();

  async function delay() {
    if (!sessionId || locked) return;
    error = "";
    busy = true;
    timerSession = sessionId;
    let generation: string;
    try {
      generation = await commandUpscaleGeneration();
      if (disposed || timerSession !== sessionId) return;
    } catch (reason) {
      reportError("upscale.timer", reason);
      error = "タイマーを開始できませんでした。";
      return;
    } finally {
      busy = false;
    }
    deadline = Date.now() + 5000;
    countdown = 5;
    timer = setInterval(() => {
      const left = deadline - Date.now();
      if (left > 0) {
        countdown = Math.ceil(left / 1000);
      } else if (left < -1500 || timerSession !== sessionId) {
        cancelTimer("ゲームの状態を確認できなかったため、タイマーを中止しました。");
      } else {
        cancelTimer();
        void submit("timer", generation);
      }
    }, 250);
  }

  async function submit(action: "save" | "start" | "timer", generation: string | null = null) {
    if (!profile || busy || countdown || (action !== "save" && launching)) return;
    const expected = sessionId;
    const { model, fps, autoStart } = profile;
    busy = true;
    error = "";
    let saved = false;
    try {
      await commandSetAppSetting(key, model || autoStart ? JSON.stringify({ model, fps, autoStart }) : null);
      if (disposed) return;
      saved = true;
      if (action !== "save") {
        if (expected !== sessionId || launching) {
          error = "プレイ状況が変わりました。もう一度お試しください。";
          return;
        }
        if (expected) {
          await commandStartGameUpscale(gameId, expected, generation);
        } else if (action === "start") {
          dispatch("play");
        }
      }
      if (!disposed) dispatch("close");
    } catch (reason) {
      reportError("upscale.submit", reason);
      error = saved
        ? trackingNotice(getErrorDetail(reason)) ?? "開始できませんでした。ゲームをウィンドウ表示にしてお試しください。"
        : "設定を保存できませんでした。もう一度お試しください。";
    } finally {
      busy = false;
    }
  }
</script>

<Modal
  isOpen
  title="リアルタイム超解像"
  maxWidth="max-w-136"
  autofocusCloseButton
  on:close={() => dispatch("close")}
>
  <div class="upscale-dialog">
    <h3 title={gameName}>{gameName}</h3>
    {#if profile && model}
      {#if countdown}
        <div class="timer" role="status">
          <strong>{countdown}</strong>
          ゲーム画面に切り替えてください
        </div>
      {:else}
        <p>ゲームは画面より小さいウィンドウにしてください。縦横比を保ったまま、そのモニターに全画面で表示します。</p>
        <fieldset disabled={locked}>
          <legend>この作品の画質</legend>
          <div class="models">
            <button type="button" aria-pressed={profile.model === null} on:click={() => profile && (profile.model = null)}>
              共通<span>（{profile.common.name}）</span>
            </button>
            {#each upscaleModels as item}
              <button type="button" aria-pressed={profile.model === item.value} on:click={() => profile && (profile.model = item.value)}>
                {item.name}
              </button>
            {/each}
          </div>
          <p aria-live="polite">{model.detail}</p>
          {#if model.value === "loop"}
            <div class="fps">
              <label for="work-upscale-fps">目標FPS</label>
              {#if profile.model === null}
                <span>{profile.commonFps} FPS（共通）</span>
              {:else}
                <select id="work-upscale-fps" bind:value={profile.fps}>
                  {#each frameRates as fps}<option value={fps}>{fps} FPS</option>{/each}
                </select>
              {/if}
            </div>
          {/if}
          <label class="auto">
            <input type="checkbox" bind:checked={profile.autoStart} />
            次回からこの作品を起動したら自動で全画面にする
          </label>
        </fieldset>
        {#if uncertain}
          <p role="status">ゲームの起動を確認できません。閉じて「プレイ」を押すと再確認できます。</p>
        {/if}
        <p class="hint">
          {#if shortcut}<kbd>{shortcut}</kbd> で切り替え。{/if}
          <kbd>Alt</kbd> + <kbd>Tab</kbd> で別のアプリに移ると解除します。
        </p>
      {/if}
    {:else if !error}
      <p role="status">設定を読み込んでいます…</p>
    {/if}
    {#if error}<p role="alert">{error}</p>{/if}
  </div>
  <div slot="footer" class="modal-actions flex items-center justify-end flex-wrap gap-2 p-4 border-t-1px border-solid border-border-primary">
    {#if countdown}
      <Button text="タイマーを中止" on:click={() => cancelTimer()} />
    {:else if profile}
      <Button text="設定を保存" disabled={busy} on:click={() => submit("save")} />
      {#if sessionId}
        <Button text="5秒後に開始" disabled={busy || launching} on:click={delay} />
      {/if}
      <Button
        variant="success"
        text={uncertain ? "起動未確認" : launching ? "ゲームの検出待ち" : sessionId ? "今すぐ全画面にする" : "超解像でプレイ"}
        disabled={busy || launching}
        on:click={() => submit("start")}
      />
    {:else if error}
      <Button text="再読み込み" on:click={load} />
    {/if}
  </div>
</Modal>

<style>
  .upscale-dialog {
    --accent: var(--highlight, rgb(var(--color-text-link)));
    display: grid;
    gap: 12px;
    color: rgb(var(--color-text-primary));
    font-size: 14px;
    line-height: 1.55;
  }
  h3 { font-size: 16px; font-weight: 650; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  p { color: rgb(var(--color-text-secondary)); }
  fieldset { min-width: 0; }
  legend { font-weight: 600; }
  .models { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; margin: 8px 0; }
  button, select, kbd {
    color: inherit;
    border-radius: 8px;
    border: 1px solid var(--color-border-primary);
    background: rgb(var(--color-bg-tertiary));
  }
  button { min-height: 36px; padding: 4px; font-weight: 500; }
  button:hover { background: rgb(var(--color-bg-button-hover)); }
  button[aria-pressed="true"] {
    border-color: var(--accent);
    box-shadow: inset 0 0 0 1px var(--accent);
    background: color-mix(in srgb, var(--accent) 12%, transparent);
    font-weight: 650;
  }
  button:focus-visible, select:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .fps, .auto { display: flex; gap: 10px; align-items: center; margin-top: 12px; }
  .fps { justify-content: space-between; }
  select { padding: 5px 8px; }
  .auto { cursor: pointer; border-top: 1px solid var(--color-border-primary); padding-top: 12px; }
  input { width: 16px; height: 16px; accent-color: var(--accent); }
  .hint { font-size: 13px; }
  kbd { padding: 1px 5px; border-radius: 4px; font: inherit; }
  [role="alert"] { color: rgb(var(--color-text-primary)); font-weight: 600; }
  .timer { display: grid; justify-items: center; gap: 12px; padding: 24px 0; }
  .timer strong { font-size: 48px; font-variant-numeric: tabular-nums; }
</style>
