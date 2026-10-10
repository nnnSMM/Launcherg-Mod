import { get } from "svelte/store";
import { location, push } from "svelte-spa-router";
import { customDesign } from "@/store/customDesign";
import { extensionNativeView } from "@/store/extensionView";
import { openDesignSettingsTab } from "@/store/tabs";

export function isExtensionWorkspaceRoute(route: string, nativeRoutes: readonly string[] = []) {
  return ["/", "/demo", "/stats", "/settings/play-status", "/extensions/current"].includes(route) || /^\/works\/\d+(?:\?.*)?$/.test(route) || nativeRoutes.includes(route);
}

export function editExtension() {
  extensionNativeView.set(true);
  return openDesignSettingsTab();
}
export function exitExtensionPreview() {
  // Navigate first: an active saved workspace must not flash/restart on cancel.
  const navigation = editExtension();
  customDesign.cancelPreview();
  return navigation;
}
export function leaveDesignStudio() {
  customDesign.cancelPreview();
  extensionNativeView.set(false);
  return push(__PUBLIC_DEMO_BUILD__ ? "/demo" : "/");
}
export function showStandardWorkspace() {
  extensionNativeView.set(true);
  if (get(location) === "/extensions/current" || get(location) === "/settings/design") return push(__PUBLIC_DEMO_BUILD__ ? "/demo" : "/");
}
