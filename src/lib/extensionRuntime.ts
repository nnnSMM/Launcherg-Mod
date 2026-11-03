import DOMPurify from "dompurify";
import type { DesignExtension } from "./designPack";
import { MAX_EXTENSION_CSS } from "./designPackCore";

export const MAX_EXTENSION_OUTPUT = 65536;
export function extensionCss(css: string): string {
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, "");
  if (plain.length > MAX_EXTENSION_CSS || /[\\<]|(?:url|image-set|image|src|paint|attr)\s*\(/i.test(plain) || /@(?!media\b|supports\b|container\b|keyframes\b|layer\b)/i.test(plain)) throw new Error("拡張CSSでは外部リソース・エスケープ・importを使用できません。");
  return plain;
}
export function extensionMarkup(html: string): DocumentFragment {
  if (html.length > MAX_EXTENSION_OUTPUT) throw new Error("拡張画面のHTMLは64KB以内にしてください。");
  const clean = DOMPurify.sanitize(html, { USE_PROFILES: { html: true, svg: true }, RETURN_DOM_FRAGMENT: true,
    FORBID_TAGS: ["style", "form", "iframe", "object", "embed", "audio", "video", "source", "link", "meta", "base", "foreignObject", "animate", "animateTransform", "set"],
    FORBID_ATTR: ["style", "href", "xlink:href", "src", "srcset", "poster", "action", "formaction", "target", "ping", "autofocus", "popover", "popovertarget", "popovertargetaction", "command", "commandfor"],
  });
  // SVG resource attributes and presentation attributes must not fetch resources.
  for (const element of clean.querySelectorAll("*")) for (const attribute of [...element.attributes]) {
    if (/[\\]|url\s*\(|(?:https?:|file:|asset:|javascript:|data:)/i.test(attribute.value)) element.removeAttribute(attribute.name);
  }
  return clean;
}

// Only this trusted broker runs in the opaque iframe. Generated JavaScript runs
// in its blob Worker, which inherits the broker's connect-src 'none' policy.
// The Worker has no DOM, parent window, localStorage or Tauri bridge.
export function extensionBroker(extension: DesignExtension, channel: string): string {
  const worker = `let eventHandler = () => {}, dataHandler = () => {}; let sequence = 0; const pending = new Map();
const app = {
 data: {}, state: null,
 render(html, css = '') { self.postMessage({type:'view', html, css, route:app.data.route}); },
 onEvent(handler) { eventHandler = handler; }, onData(handler) { dataHandler = handler; },
 call(method, args = {}, token) { return new Promise((resolve, reject) => { const id = ++sequence; pending.set(id, {resolve, reject}); self.postMessage({type:'call', id, method, args, token}); }); },
 escape(value) { return String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
};
self.addEventListener('message', async ({data:m}) => {
 try {
  if (m.type === 'init') { app.data = m.data; app.state = m.state; await (async () => {\n${extension.javascript}\n})(); self.postMessage({type:'ready', task:m.task}); }
  else if (m.type === 'data') { app.data = m.data; await dataHandler(); self.postMessage({type:'done', task:m.task}); }
  else if (m.type === 'event') { await eventHandler(m.event); self.postMessage({type:'done', task:m.task, token:m.event.token}); }
  else if (m.type === 'result') { const p = pending.get(m.id); if (p) { pending.delete(m.id); m.error ? p.reject(new Error(m.error)) : p.resolve(m.value); } }
 } catch (error) { self.postMessage({type:'error', message:String(error?.message ?? error)}); }
});`;
  const literal = (value: string) => JSON.stringify(value).replace(/</g, "\\u003c");
  const broker = `const channel = ${literal(channel)}; const worker = new Worker(URL.createObjectURL(new Blob([${literal(worker)}], {type:'text/javascript'}))); const timers = new Map(); const pending = new Set(); let sequence = 0; let stopped = false;
const send = payload => parent.postMessage({channel, payload}, '*');
const stop = () => { stopped = true; timers.forEach(clearTimeout); timers.clear(); pending.clear(); worker.terminate(); };
const arm = task => { timers.set(task, setTimeout(() => { stop(); send({type:'error', message:'拡張の処理が時間内に完了しませんでした。'}); }, 5000)); };
worker.onmessage = ({data}) => { if ((data.type === 'ready' || data.type === 'done') && timers.has(data.task)) { clearTimeout(timers.get(data.task)); timers.delete(data.task); } send(data); };
worker.onerror = event => { stop(); send({type:'error', message:'拡張JavaScriptを開始できませんでした。'+(event.message || '')}); };
addEventListener('message', ({source, data}) => { if (stopped || source !== parent || data?.channel !== channel) return; const payload = data.payload;
 if (payload?.type === 'api-pending') { pending.add(payload.id); timers.forEach((timer, task) => { clearTimeout(timer); timers.set(task, null); }); return; }
 if (payload?.type === 'result') { pending.delete(payload.id); if (!pending.size) timers.forEach((timer, task) => { if (timer === null) arm(task); }); }
 if (['init','data','event'].includes(payload?.type)) { payload.task = ++sequence; pending.size ? timers.set(payload.task, null) : arm(payload.task); }
 worker.postMessage(payload); });
send({type:'broker-ready'});`;
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; worker-src blob:; connect-src 'none'; form-action 'none'; base-uri 'none'"><script>${broker}</script>`;
}
