<script lang="ts">
  import ButtonBase from "@/components/UI/ButtonBase.svelte";
  import Input from "@/components/UI/Input.svelte";
  import { open } from "@tauri-apps/plugin-dialog";
  import { createEventDispatcher } from "svelte";

  export let path: string;
  export let label: string;
  export let ariaLabel: string | undefined = undefined;
  export let hint = "";
  export let placeholder: string = "";
  export let withFilter = true;
  export let directory = false;
  export let browseButtonBorderless = false;
  export let browseButtonLabel = "ファイルを選択";
  export let disabled = false;

  const dispatcher = createEventDispatcher<{ update: { value: string } }>();

  const openDialog = async () => {
    if (disabled) {
      return;
    }
    const selected = await open({
      multiple: false,
      filters: withFilter
        ? [
            {
              name: "ゲームの起動ファイル",
              extensions: ["exe", "lnk", "url"],
            },
          ]
        : [],
      directory,
    });
    if (selected === null || Array.isArray(selected)) {
      return;
    }
    const selectedPath = typeof selected === "string" ? selected : selected.path;
    path = selectedPath;
    dispatcher("update", { value: selectedPath });
  };
</script>

<div class="flex gap-2 items-end">
  <div class="flex-1 min-w-0">
    <Input value={path} {label} {ariaLabel} {hint} {placeholder} {disabled} on:update />
  </div>
  <ButtonBase
    type="button"
    appendClass="w-10 h-9 shrink-0 grid place-items-center disabled:opacity-50"
    borderless={browseButtonBorderless}
    ariaLabel={browseButtonLabel}
    tooltip={{ content: browseButtonLabel }}
    {disabled}
    on:click={openDialog}
  >
    <svg width="19" height="19" viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor"
      stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M2 15V5a1.5 1.5 0 0 1 1.5-1.5H8l2 2h6A1.5 1.5 0 0 1 17.5 7v1.5M2 15l1.5-5a1.5 1.5 0 0 1 1.5-1h13l-1.8 6a2 2 0 0 1-1.9 1.5H3.5A1.5 1.5 0 0 1 2 15Z" />
    </svg>
  </ButtonBase>
</div>
