import { get } from "svelte/store";
import { location, push } from "svelte-spa-router";
import { extensionNativeView, extensionEditorRecovery } from "@/store/extensionView";
import { openDesignSettingsTab } from "@/store/tabs";

export function isExtensionWorkspaceRoute(route: string, nativeRoutes: readonly string[] = []) {
  return ["/", "/demo", "/stats", "/settings/play-status", "/extensions/current"].includes(route) || /^\/works\/\d+(?:\?.*)?$/.test(route) || nativeRoutes.includes(route);
}

export async function editExtension(standardEditor = false) {
  await openDesignSettingsTab();
  extensionEditorRecovery.set(standardEditor);
  extensionNativeView.set(standardEditor);
}
export function leaveDesignStudio() {
  extensionNativeView.set(false);
  return push(__PUBLIC_DEMO_BUILD__ ? "/demo" : "/");
}
export function showStandardWorkspace() {
  extensionEditorRecovery.set(false);
  extensionNativeView.set(true);
  if (get(location) === "/extensions/current" || get(location) === "/settings/design") return push(__PUBLIC_DEMO_BUILD__ ? "/demo" : "/");
}
