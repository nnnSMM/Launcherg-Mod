import { localStorageWritable } from "@/lib/utils";

export const showSidebar = localStorageWritable("show-sidebar", !window.matchMedia?.("(max-width: 760px)")?.matches);
