<script lang="ts">
  import { onDestroy } from "svelte";
  import { get } from "svelte/store";
  import { customDesign, customDesignState, designStudioDraft } from "@/store/customDesign";
  import { designRequestPrompt, exampleDesignPack, formatDesignPack, MAX_DESIGN_LENGTH, parseDesignPack } from "@/lib/designPack";
  import { exampleExtensionPack } from "@/lib/extensionExample";
  import { designSamples } from "@/lib/designSamples";
  import { leaveDesignStudio } from "@/lib/extensionNavigation";
  import { push } from "svelte-spa-router";
  const draft = get(designStudioDraft);
  let request = "Sessionのサンプルを参考に、作品画像を魅力的に見せる独自のUIを作ってください。ライブラリ・詳細・プレイ記録・状態編集の使いやすさを整え、既存機能を保持してください。必要に応じて標準画面部品を使うか、公開APIで独自の画面を実装してください。";
  const current = get(customDesignState).pack;
  let definition = draft?.definition ?? (current ? formatDesignPack(current) : "");
  request = draft?.request ?? request;
  let message = "";
  let error = "";
  let reading = false;
  let disposed = false;
  let fileInput: HTMLInputElement;
  let step: "request" | "import" = "import";
  let showPrompt = false;
  let sampleIndex = 5;
  $: reference = $customDesignState.pack ?? exampleExtensionPack;
  let inspected = exampleDesignPack.extension;
  let inspectedTitlebar: import("@/lib/designPack").DesignTitlebar | undefined;
  let inspectedName = "";
  let hasDefinition = false;
  let isApplied = false;
  $: { try { const pack = parseDesignPack(definition); inspected = pack.extension; inspectedTitlebar = pack.titlebar; inspectedName = pack.name; hasDefinition = true; isApplied = $customDesignState.active && JSON.stringify(pack) === JSON.stringify($customDesignState.pack); } catch { hasDefinition = false; inspectedTitlebar = undefined; isApplied = false; } }
  $: prompt = showPrompt ? designRequestPrompt(request, reference) : "";
  onDestroy(() => { disposed = true; designStudioDraft.set({ request, definition }); });
  function apply() {
    customDesign.apply(parseDesignPack(definition));
    void push("/extensions/current");
  }
  const attempt = (action: () => void, success: string) => {
    error = ""; message = "";
    try { action(); message = success; } catch (cause) { error = cause instanceof Error ? cause.message : "操作を完了できませんでした。"; }
  };
  async function copy(text: string, success: string) {
    error = ""; message = "";
    try { await navigator.clipboard.writeText(text); if (!disposed) message = success; }
    catch { if (!disposed) error = "コピーできませんでした。下のテキスト欄を選択してコピーしてください。"; }
  }
  async function readFile(event: Event) {
    const file = (event.currentTarget as HTMLInputElement).files?.[0];
    if (!file) return;
    error = ""; message = ""; reading = true;
    try {
      if (file.size > MAX_DESIGN_LENGTH) throw new Error("デザインファイルは64KB以内で指定してください。");
      const text = await file.text();
      parseDesignPack(text);
      if (!disposed) { definition = text; message = `${file.name}を読み込みました。「このデザインを適用」で使えます。`; }
    } catch (cause) { if (!disposed) error = cause instanceof Error ? cause.message : "ファイルを読み込めませんでした。"; }
    finally { if (!disposed) { reading = false; fileInput.value = ""; } }
  }
</script>

<div class="design-studio">
  <div class="studio-content">
    <header>
      <div><h1>AIデザイン</h1><p>JSONを読み込み、「このデザインを適用」で保存して使えます。</p></div>
      <button on:click={() => void leaveDesignStudio()}>ライブラリを開く</button>
    </header>
    <nav class="studio-steps" aria-label="デザインの操作">
      <button aria-current={step === "import" ? "page" : undefined} on:click={() => step = "import"}>デザインを適用</button>
      <button aria-current={step === "request" ? "page" : undefined} on:click={() => step = "request"}>AIに作成を依頼</button>
    </nav>
    <div class="studio-panel" hidden={step !== "request"}>
      <label for="design-request">どんなUIにしたいですか？</label>
      <textarea id="design-request" class="request-input" bind:value={request} maxlength="4000" />
      <div class="studio-buttons"><button class="studio-primary" on:click={() => void copy(designRequestPrompt(request, reference), "依頼文をコピーしました。外部AIへ渡して、返ってきたJSONを取り込んでください。")}>AIへの依頼文をコピー</button></div>
      <p>依頼文には要望・実装仕様・参考サンプルを含めます。作品情報やメモは自動で含めません。</p>
      <details on:toggle={event => showPrompt = event.currentTarget.open}>
        <summary>依頼文と対応する機能</summary>
        {#if showPrompt}<textarea aria-label="AIへの依頼文" readonly value={prompt} />{/if}
        <p>一覧・詳細・プレイ記録・状態編集の画面、タイトルバー、記録を使った分析・目標・リストなどを実装できます。</p>
      </details>
    </div>
    <div class="studio-panel" hidden={step !== "import"}>
      <div class="studio-buttons"><button disabled={reading} on:click={() => fileInput.click()}>{reading ? "読み込み中…" : "JSONファイルを読み込む"}</button><select aria-label="読み込むサンプル" bind:value={sampleIndex} disabled={reading}>{#each designSamples as sample, index}<option value={index}>{sample.name.split(" · ")[0]}</option>{/each}</select><button disabled={reading} on:click={() => { const sample = designSamples[sampleIndex]; definition = formatDesignPack(sample); error = ""; message = `${sample.name.split(" · ")[0]}のJSONを読み込みました。「このデザインを適用」で使えます。`; }}>{designSamples[sampleIndex].name.split(" · ")[0]}のJSONを読み込む</button></div>
      <label for="design-definition">デザインのJSONを貼り付ける</label>
      <textarea id="design-definition" class="definition-input" bind:value={definition} disabled={reading} maxlength={MAX_DESIGN_LENGTH} spellcheck="false" placeholder={'{ "format": "launcherg-extension", ... }'} />
      <input hidden tabindex="-1" type="file" accept=".json,application/json" bind:this={fileInput} on:change={readFile} aria-label="デザインJSONファイル" disabled={reading} />
      {#if hasDefinition}<p>読み込んだデザイン：<strong>{inspectedName}</strong></p>{/if}
      {#if !isApplied}<div class="studio-buttons"><button class="studio-primary" disabled={!definition.trim() || reading} on:click={() => attempt(apply, "")}>このデザインを適用</button></div>{/if}
      <p>適用すると保存され、そのまま画面が開きます。サンプルも自作のJSONも同じ手順で使えます。前のデザインは下から戻せます。</p>
      <details><summary>コード・権限を確認</summary>{#if hasDefinition}<p>{inspected.id} · {inspected.view === "workspace" ? "ワークスペース全体" : "専用画面"}</p><ul>{#each inspected.permissions as permission}<li>{permission}</li>{/each}</ul><textarea aria-label="拡張HTML" readonly value={inspected.html} /><textarea aria-label="拡張CSS" readonly value={inspected.css} /><textarea aria-label="拡張JavaScript" readonly value={inspected.javascript} />{#if inspectedTitlebar}<p>タイトルバー</p><textarea aria-label="タイトルバーHTML" readonly value={inspectedTitlebar.html} /><textarea aria-label="タイトルバーCSS" readonly value={inspectedTitlebar.css} />{/if}{/if}<button disabled={!definition.trim() || reading} on:click={() => void copy(definition, "デザインJSONをコピーしました。")}>デザインJSONをコピー</button></details>
    </div>
    {#if error}<div class="studio-error" role="alert">{error}</div>{/if}
    {#if message}<div class="studio-message" role="status">{message}</div>{/if}
    <details class="studio-saved"><summary>デザインを戻す<span>{$customDesignState.pack?.name ?? "未適用"}</span></summary><div class="studio-buttons">{#if $customDesignState.pack && !$customDesignState.active}<button on:click={() => attempt(customDesign.activate, "保存したデザインを有効にしました。")}>保存したデザインを使う</button>{/if}<button disabled={!$customDesignState.previous} on:click={() => attempt(customDesign.restorePrevious, "前のデザインに戻しました。")}>前のデザインに戻す</button><button disabled={!$customDesignState.active} on:click={() => attempt(customDesign.deactivate, "標準デザインに戻しました。")}>標準デザインに戻す</button></div></details>
  </div>
</div>

<style>
  .design-studio { height: 100%; overflow-y: auto; background: rgb(var(--color-bg-primary)); color: rgb(var(--color-text-primary)); font: 14px/1.7 system-ui, sans-serif; }
  .design-studio::-webkit-scrollbar, textarea::-webkit-scrollbar { width: .55rem; height: .3rem; }
  .design-studio::-webkit-scrollbar-track, textarea::-webkit-scrollbar-track { background: transparent; }
  .design-studio::-webkit-scrollbar-thumb, textarea::-webkit-scrollbar-thumb { background-color: rgb(var(--color-scrollbar-thumb)); border: 1px solid transparent; background-clip: padding-box; border-radius: 999px; }
  .design-studio::-webkit-scrollbar-thumb:hover, textarea::-webkit-scrollbar-thumb:hover { background-color: rgb(var(--color-scrollbar-thumb-hover)); }
  .design-studio::-webkit-scrollbar-button, textarea::-webkit-scrollbar-button { display: none; }
  .design-studio::-webkit-scrollbar-corner, textarea::-webkit-scrollbar-corner { background: transparent; }
  @supports not selector(::-webkit-scrollbar) {
    .design-studio, textarea { scrollbar-width: thin; scrollbar-color: rgb(var(--color-scrollbar-thumb)) transparent; }
  }
  .studio-content { max-width: 880px; margin: auto; padding: 36px 32px 48px; }
  header { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 28px; }
  h1 { font-size: 26px; font-weight: 600; letter-spacing: -.03em; }
  p { color: rgb(var(--color-text-secondary)); font-size: 12px; margin: 8px 0 16px; }
  .studio-steps { display: flex; gap: 12px; padding-bottom: 20px; }
  .studio-steps button { display: flex; align-items: center; gap: 8px; flex: 1; text-align: left; background: transparent; }
  .studio-steps [aria-current] { border-color: rgb(var(--color-accent-accent)); color: rgb(var(--color-accent-accent)); }
  .studio-panel { padding: 24px; border: 1px solid var(--color-border-primary); border-radius: 12px; }
  label { display: block; font-size: 13px; font-weight: 500; margin-bottom: 12px; }
  textarea { display: block; width: 100%; padding: 14px; resize: vertical; border: 1px solid var(--color-border-primary); border-radius: 8px; background: rgb(var(--color-bg-secondary)); color: inherit; margin-bottom: 16px; line-height: 1.8; font-size: 13px; }
  .request-input { min-height: 180px; }
  .definition-input { min-height: 240px; font: 12px/1.7 Consolas, monospace; }
  button { padding: 10px 14px; border: 1px solid var(--color-border-primary); border-radius: 8px; background: rgb(var(--color-bg-tertiary)); color: inherit; font: inherit; font-size: 12px; cursor: pointer; }
  select { padding: 10px 14px; border: 1px solid var(--color-border-primary); border-radius: 8px; background: rgb(var(--color-bg-secondary)); color: inherit; font: inherit; font-size: 12px; }
  button:disabled { opacity: .5; cursor: not-allowed; }
  .studio-primary { background: rgb(var(--color-text-primary)); color: rgb(var(--color-bg-primary)); }
  .studio-buttons { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
  textarea:focus-visible, button:focus-visible, summary:focus-visible { outline: 2px solid rgb(var(--color-accent-accent)); outline-offset: 3px; }
  details { margin-top: 20px; border-top: 1px solid var(--color-border-primary); padding-top: 16px; }
  summary { cursor: pointer; font-size: 12px; margin-bottom: 12px; }
  details textarea { height: 220px; font: 11px/1.7 Consolas, monospace; }
  ul { margin: 12px 0; padding-left: 18px; font-size: 12px; list-style: disc; }
  .studio-error, .studio-message { padding: 14px; margin-top: 16px; border: 1px solid var(--color-border-primary); border-radius: 8px; font-size: 12px; }
  .studio-error { border-color: rgb(var(--color-accent-error)); }
  .studio-saved { margin-top: 28px; }
  .studio-saved summary span { margin-left: 16px; color: rgb(var(--color-text-secondary)); }
  @media (max-width: 650px) { .studio-content { padding: 24px 16px; } .studio-panel { padding: 16px; } }
</style>
