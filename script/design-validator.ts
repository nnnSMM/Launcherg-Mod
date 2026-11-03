import { preflightDesignPack } from "../src/lib/designPreflight";

declare global { interface Window { launchergDesignPreflight: typeof preflightDesignPack } }
window.launchergDesignPreflight = preflightDesignPack;

const source = document.getElementById("design-json");
const output = document.getElementById("result");
const file = document.getElementById("design-file");
const button = document.getElementById("check");
if (source instanceof HTMLTextAreaElement && output && file instanceof HTMLInputElement && button instanceof HTMLButtonElement) {
  const check = () => { output.textContent = JSON.stringify(preflightDesignPack(source.value), null, 2); };
  button.addEventListener("click", check);
  file.addEventListener("change", async () => {
    const selected = file.files?.[0];
    if (!selected) return;
    try { source.value = await selected.text(); check(); }
    catch (error) { output.textContent = String(error); }
  });
}
