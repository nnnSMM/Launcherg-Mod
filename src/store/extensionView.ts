import { writable } from "svelte/store";
// Always reachable outside generated markup. This is deliberately not persisted.
export const extensionNativeView = writable(false);
