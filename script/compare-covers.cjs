// npm install --prefix <temp> sharp@0.34.5 playwright-core@1.56.1
// Set NODE_PATH to <temp>/node_modules, then run:
// node script/compare-covers.cjs <new-report.html> <numeric game IDs...>
const fs = require("node:fs/promises");
const path = require("node:path");
const sharp = require("sharp");
const { chromium } = require("playwright-core");

const labels = ["Edge 標準", "Lanczos3", "Mitchell", "MKS2021", "Lanczos3 + 抑制"];

// Limit overshoot to the RGB range in each output pixel's source footprint.
function clampRinging(source, width, height, lanczos, w, h) {
  const result = Buffer.from(lanczos);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let c = 0; c < 3; c++) {
        let min = 255, max = 0;
        for (let j = Math.floor(y * height / h); j < (y + 1) * height / h; j++) {
          for (let i = Math.floor(x * width / w); i < (x + 1) * width / w; i++) {
            const value = source[(j * width + i) * 3 + c];
            min = Math.min(min, value);
            max = Math.max(max, value);
          }
        }
        const p = (y * w + x) * 3 + c;
        result[p] = Math.max(min, Math.min(max, result[p]));
      }
    }
  }
  return result;
}

const uri = png => "data:image/png;base64," + png.toString("base64");

async function compare(page, id) {
  const file = path.join(process.env.APPDATA, "ryoha.moe", "launcherg", "thumbnails", id + ".png");
  const { data, info } = await sharp(file).flatten({ background: "#20242b" })
    .toColourspace("srgb").raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  const input = () => sharp(data, { raw: { width, height, channels: 3 } });
  await page.setContent('<style>body{margin:0}</style><img style="display:block" src="' +
    uri(await input().png().toBuffer()) + '">');
  const img = page.locator("img");
  await img.evaluate(el => el.decode());
  let html = "";
  for (const w of [128, 224]) {
    const h = Math.max(1, Math.round(height * w / width));
    if (w > width || h > 2048) throw Error("Unsupported dimensions for " + id);
    await img.evaluate((el, size) => Object.assign(el, size), { width: w, height: h });
    const images = [await img.screenshot()];
    for (const kernel of ["lanczos3", "mitchell", "mks2021"]) {
      images.push(await input().resize(w, h, { kernel, fit: "fill" }).png().toBuffer());
    }
    const pixels = await sharp(images[1]).raw().toBuffer();
    const limited = clampRinging(data, width, height, pixels, w, h);
    images.push(await sharp(limited, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer());
    console.log(id, w, h, "clamped channels", limited.reduce((n, v, i) => n + (v !== pixels[i]), 0));
    html += `<section><h2>#${id}　${width} × ${height} → ${w} × ${h}</h2>
      <div style="--w:${w}px">${images.map((png, i) =>
        `<figure><figcaption>${labels[i]}</figcaption><img src="${uri(png)}"></figure>`).join("")}</div></section>`;
  }
  return html;
}

async function main() {
  const [output, ...ids] = process.argv.slice(2);
  if (!output?.endsWith(".html") || !ids.length || ids.some(id => !/^\d+$/.test(id))) {
    throw Error("Expected a new .html file and numeric game IDs");
  }
  const browser = await chromium.launch({ channel: "msedge" });
  try {
    const page = await browser.newPage({ deviceScaleFactor: 1 });
    let html = `<!doctype html><html lang="ja"><meta charset="utf-8">
<title>表紙の縮小比較</title>
<style>
body{background:#15181e;color:#f3f5fa;font:15px system-ui;margin:24px}
h1{font-size:24px}h2{font-size:16px;color:#92dcc7}
section{border-top:1px solid #414751;margin:24px 0}
div{display:flex;gap:16px;overflow:auto;padding-bottom:12px}
figure{margin:0}figcaption{font-size:13px;margin-bottom:8px;white-space:nowrap}
img{display:block;width:var(--w);image-rendering:pixelated}
body:has(:checked) img{width:calc(3 * var(--w))}
label{position:sticky;top:0;display:block;background:#252c35;padding:12px;cursor:pointer}
</style>
<h1>表紙の縮小比較</h1>
<p>Edge ${browser.version()} の標準描画（ヘッドレス、倍率100%）と sharp ${sharp.versions.sharp} の比較。アプリ内の描画とは差が出る場合があります。</p>
<p>表紙全体を同じ寸法に縮小。右端は元画像の対応範囲内にRGB値を制限した試作です。髪の細線、ロゴの縁、模様のちらつきを見比べてください。</p>
<label><input type="checkbox"> 縮小後の画素を3倍に拡大して見る（横スクロール可）</label>`;
    for (const id of ids) html += await compare(page, id);
    await fs.writeFile(output, html + "</html>", { flag: "wx" });
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
