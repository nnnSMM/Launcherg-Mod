<script lang="ts">
  import { onDestroy } from "svelte";
  import { get } from "svelte/store";
  import { customDesign, customDesignState, previewDesign, designStudioDraft } from "@/store/customDesign";
  import { designRequestPrompt, exampleDesignPack, MAX_DESIGN_LENGTH, parseDesignPack } from "@/lib/designPack";
  import { exampleExtensionPack } from "@/lib/extensionExample";
  import { extensionNativeView } from "@/store/extensionView";
  import { extensionCss } from "@/lib/extensionRuntime";
  import { titlebarMarkup } from "@/lib/designTitlebar";
  import { push } from "svelte-spa-router";
  const isDemoBuild = __PUBLIC_DEMO_BUILD__;
  const draft = get(designStudioDraft);
  let request = "Sessionのサンプルを参考に、作品画像を魅力的に見せる独自のUIを作ってください。ライブラリ・詳細・プレイ記録・状態編集の使いやすさを整え、既存機能を保持してください。必要に応じて標準画面部品を使うか、公開APIで独自の画面を実装してください。";
  const current = get(previewDesign) ?? get(customDesignState).pack;
  let definition = draft?.definition ?? (current ? JSON.stringify(current, null, 2) : "");
  request = draft?.request ?? request;
  let message = "";
  let error = "";
  let reading = false;
  let disposed = false;
  let fileInput: HTMLInputElement;
  let step: "request" | "import" = definition ? "import" : "request";
  let showPrompt = false;
  $: reference = $previewDesign ?? $customDesignState.pack ?? exampleExtensionPack;
  let inspected = exampleDesignPack.extension;
  let inspectedTitlebar: import("@/lib/designPack").DesignTitlebar | undefined;
  let hasDefinition = false;
  $: { try { const pack = parseDesignPack(definition); inspected = pack.extension; inspectedTitlebar = pack.titlebar; hasDefinition = true; } catch { hasDefinition = false; inspectedTitlebar = undefined; } }
  $: prompt = showPrompt ? designRequestPrompt(request, reference) : "";
  onDestroy(() => { disposed = true; designStudioDraft.set({ request, definition }); });
  function preview() {
    const pack = parseDesignPack(definition);
    extensionCss(pack.extension.css);
    if (pack.titlebar) titlebarMarkup(pack.titlebar);
    customDesign.preview(pack);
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
      if (!disposed) { definition = text; message = `${file.name}を読み込みました。「プレビュー」で確認できます。`; }
    } catch (cause) { if (!disposed) error = cause instanceof Error ? cause.message : "ファイルを読み込めませんでした。"; }
    finally { if (!disposed) { reading = false; fileInput.value = ""; } }
  }
</script>

<div class="design-studio">
  <div class="studio-content">
    <header>
      <div><h1>AIデザイン</h1><p>外部AIに依頼して、あなただけの画面を作れます。</p></div>
      {#if $previewDesign || ($customDesignState.active && $customDesignState.pack)}
        <button on:click={() => { extensionNativeView.set(false); void push("/extensions/current"); }}>使用中の画面を開く →</button>
      {/if}
    </header>
    <nav class="studio-steps" aria-label="デザイン作成の手順">
      <button aria-current={step === "request" ? "step" : undefined} on:click={() => step = "request"}><span>1</span>依頼を作る</button>
      <button aria-current={step === "import" ? "step" : undefined} on:click={() => step = "import"}><span>2</span>JSONを取り込む</button>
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
      <label for="design-definition">AIから返ってきたJSON</label>
      <textarea id="design-definition" class="definition-input" bind:value={definition} disabled={reading} maxlength={MAX_DESIGN_LENGTH} spellcheck="false" placeholder={'{ "format": "launcherg-extension", ... }'} />
      <input hidden tabindex="-1" type="file" accept=".json,application/json" bind:this={fileInput} on:change={readFile} aria-label="デザインJSONファイル" disabled={reading} />
      <div class="studio-buttons"><button class="studio-primary" disabled={!definition.trim() || reading} on:click={() => attempt(preview, "")}>デザインをプレビュー</button><button disabled={reading} on:click={() => fileInput.click()}>{reading ? "読み込み中…" : "ファイルから読み込む"}</button></div>
      <p>プレビューしてから保存できます。プレビュー中の作品編集やデータ保存は、終了しても元に戻りません。</p>
      <details><summary>Sessionサンプルを使う</summary><p>大型の表紙一覧・プレイ記録・状態編集を備えた画面です。</p><button disabled={reading} on:click={() => { definition = JSON.stringify(exampleExtensionPack, null, 2); error = ""; message = "Sessionサンプルを入力しました。プレビューで確認できます。"; }}>サンプルJSONを入れる</button></details>
      <details><summary>コード・権限を確認</summary>{#if hasDefinition}<p>{inspected.id} · {inspected.view === "workspace" ? "ワークスペース全体" : "専用画面"}</p><ul>{#each inspected.permissions as permission}<li>{permission}</li>{/each}</ul><textarea aria-label="拡張HTML" readonly value={inspected.html} /><textarea aria-label="拡張CSS" readonly value={inspected.css} /><textarea aria-label="拡張JavaScript" readonly value={inspected.javascript} />{#if inspectedTitlebar}<p>タイトルバー</p><textarea aria-label="タイトルバーHTML" readonly value={inspectedTitlebar.html} /><textarea aria-label="タイトルバーCSS" readonly value={inspectedTitlebar.css} />{/if}{/if}<button disabled={!definition.trim() || reading} on:click={() => void copy(definition, "デザインJSONをコピーしました。")}>デザインJSONをコピー</button></details>
    </div>
    {#if error}<div class="studio-error" role="alert">{error}</div>{/if}
    {#if message}<div class="studio-message" role="status">{message}</div>{/if}
    <details class="studio-saved"><summary>保存したデザイン<span>{$customDesignState.pack?.name ?? "未保存"}</span></summary><div class="studio-buttons"><button disabled={!$customDesignState.pack} on:click={() => attempt(customDesign.activate, "保存したデザインを有効にしました。")}>保存したデザインを使う</button><button disabled={!$customDesignState.previous} on:click={() => attempt(customDesign.restorePrevious, "前のデザインに戻しました。")}>前のデザインに戻す</button><button disabled={!$customDesignState.active && !$previewDesign} on:click={() => attempt(customDesign.deactivate, "標準デザインに戻しました。")}>標準デザインに戻す</button><button on:click={() => void push(isDemoBuild ? "/demo" : "/")}>ライブラリを開く</button></div></details>
  </div>
</div>

<style>
  .design-studio { height: 100%; overflow-y: auto; background: rgb(var(--color-bg-primary)); color: rgb(var(--color-text-primary)); font: 14px/1.7 system-ui, sans-serif; }
  .studio-content { max-width: 880px; margin: auto; padding: 36px 32px 48px; }
  header { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 28px; }
  h1 { font-size: 26px; font-weight: 600; letter-spacing: -.03em; }
  p { color: rgb(var(--color-text-secondary)); font-size: 12px; margin: 8px 0 16px; }
  .studio-steps { display: flex; gap: 12px; padding-bottom: 20px; }
  .studio-steps button { display: flex; align-items: center; gap: 8px; flex: 1; text-align: left; background: transparent; }
  .studio-steps span { display: grid; place-items: center; width: 24px; height: 24px; border-radius: 50%; background: rgb(var(--color-bg-tertiary)); }
  .studio-steps [aria-current] { border-color: rgb(var(--color-accent-accent)); color: rgb(var(--color-accent-accent)); }
  .studio-panel { padding: 24px; border: 1px solid var(--color-border-primary); border-radius: 12px; }
  label { display: block; font-size: 13px; font-weight: 500; margin-bottom: 12px; }
  textarea { display: block; width: 100%; padding: 14px; resize: vertical; border: 1px solid var(--color-border-primary); border-radius: 8px; background: rgb(var(--color-bg-secondary)); color: inherit; margin-bottom: 16px; line-height: 1.8; font-size: 13px; }
  .request-input { min-height: 180px; }
  .definition-input { min-height: 240px; font: 12px/1.7 Consolas, monospace; }
  button { padding: 10px 14px; border: 1px solid var(--color-border-primary); border-radius: 8px; background: rgb(var(--color-bg-tertiary)); color: inherit; font: inherit; font-size: 12px; cursor: pointer; }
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
