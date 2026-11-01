import "virtual:uno.css";
import "@unocss/reset/tailwind-compat.css";
import "./index.scss";
import "tippy.js/dist/tippy.css";
import MobileCompanion from "./views/MobileCompanion.svelte";
const target = document.getElementById("app");
if (target) new MobileCompanion({target});
