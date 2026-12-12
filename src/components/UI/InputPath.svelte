<script lang="ts">
  import Button from "@/components/UI/Button.svelte";
  import Input from "@/components/UI/Input.svelte";
  import { open } from "@tauri-apps/plugin-dialog";
  import { createEventDispatcher } from "svelte";

  export let path: string;
  export let label: string;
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
    <Input value={path} {label} {placeholder} {disabled} on:update />
  </div>
  <Button
    type="button"
    leftIcon="i-material-symbols-folder-outline-rounded"
    borderless={browseButtonBorderless}
    ariaLabel={browseButtonLabel}
    tooltip={{ content: browseButtonLabel }}
    {disabled}
    on:click={openDialog}
  />
</div>
