import { writable } from "svelte/store";
// Always reachable outside generated markup. This is deliberately not persisted.
export const extensionNativeView = writable(false);
// Recovery is temporary; an explicit choice to use the standard workspace is not.
export const extensionEditorRecovery = writable(false);
