import { writable } from "svelte/store";
import type { TrackingState } from "@/lib/command";

export const trackingState = writable<TrackingState | null>(null);
