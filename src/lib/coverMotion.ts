// Windowed sinc, two lobes (https://usage.imagemagick.org/filter/).
// A 1.5x source needs at most 3 texels on either side of a pixel centre.
const fragment = `#version 300 es
precision highp float;
uniform sampler2D cover;
uniform vec2 viewportSize;
uniform vec2 imageSize;
uniform vec2 position;
out vec4 color;

float lanczos(float x) {
  if (abs(x) >= 2.0) return 0.0;
  if (abs(x) < 0.0001) return 1.0;
  float a = 3.14159265 * x;
  return sin(a) * sin(0.5 * a) * 2.0 / (a * a);
}

void main() {
  vec2 pixel = vec2(gl_FragCoord.x, viewportSize.y - gl_FragCoord.y);
  vec2 local = pixel - (viewportSize - imageSize) * position;
  if (any(lessThan(local, vec2(0.0))) || any(greaterThanEqual(local, imageSize))) {
    color = vec4(0.0);
    return;
  }
  ivec2 size = textureSize(cover, 0);
  vec2 ratio = vec2(size) / imageSize;
  vec2 source = local * ratio - 0.5;
  ivec2 start = ivec2(floor(source)) - 2;
  vec2 footprint = clamp(ratio, vec2(1.0), vec2(1.5));
  vec2 weights[6];
  vec2 total = vec2(0.0);
  for (int i = 0; i < 6; ++i) {
    vec2 d = (vec2(start + i) - source) / footprint;
    weights[i] = vec2(lanczos(d.x), lanczos(d.y));
    total += weights[i];
  }
  vec4 sum = vec4(0.0);
  for (int y = 0; y < 6; ++y) {
    vec4 row = vec4(0.0);
    for (int x = 0; x < 6; ++x) {
      ivec2 tap = clamp(start + ivec2(x,y), ivec2(0), size - 1);
      row += texelFetch(cover, tap, 0) * weights[x].x;
    }
    sum += row * weights[y].y;
  }
  color = sum / (total.x * total.y);
  color.rgb = clamp(color.rgb, vec3(0.0), vec3(max(color.a, 0.0)));
}`;

// One context for all cards, including overlapping enter/leave transitions.
function createRenderer() {
  const surface = new OffscreenCanvas(1, 1);
  const gl = surface.getContext("webgl2", { antialias: false, depth: false });
  if (!gl) return null;
  const program = gl.createProgram();
  if (!program) return null;
  for (const type of [gl.VERTEX_SHADER, gl.FRAGMENT_SHADER]) {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, type === gl.FRAGMENT_SHADER ? fragment : `#version 300 es
      void main() {
        gl_Position = vec4(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0, 0.0, 1.0);
      }`);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  const viewport = gl.getUniformLocation(program, "viewportSize");
  const image = gl.getUniformLocation(program, "imageSize");
  const position = gl.getUniformLocation(program, "position");
  return { surface, gl, viewport, image, position };
}

let renderer: ReturnType<typeof createRenderer> | undefined;

// The canvas is a sibling so the image's CSS transform cannot resample it.
export function coverCanvas(img: HTMLImageElement) {
  const canvas = document.createElement("canvas");
  const width = img.offsetWidth, height = img.offsetHeight;
  canvas.width = Math.round(width * window.devicePixelRatio);
  canvas.height = Math.round(height * window.devicePixelRatio);
  canvas.setAttribute("aria-hidden", "true");
  canvas.style.cssText = `pointer-events:none;position:absolute;left:${img.offsetLeft}px;top:${img.offsetTop}px;width:${width}px;height:${height}px;border-radius:${getComputedStyle(img).borderRadius}`;
  return canvas;
}

// Keep the raster grid fixed while the underlying CSS transition drives the zoom.
export function animateCover(
  img: HTMLImageElement, zoom: HTMLElement, sw: number, sh: number, isMoving: () => boolean,
) {
  if (typeof OffscreenCanvas === "undefined" || !img.isConnected) return;
  const style = getComputedStyle(img);
  const top = style.objectPosition === "50% 0%";
  if ((!top && style.objectPosition !== "50% 50%") ||
      !["cover", "contain"].includes(style.objectFit)) return;
  const canvas = coverCanvas(img);
  const target = canvas.getContext("bitmaprenderer");
  if (!target) return;
  if (renderer === undefined) renderer = createRenderer();
  if (!renderer) return;
  const { surface, gl, viewport, image, position } = renderer;
  const texture = gl.createTexture();
  if (!texture) return;
  const opacity = img.style.opacity;
  let frame = 0;
  function stop() {
    cancelAnimationFrame(frame);
    gl.deleteTexture(texture);
    canvas.remove();
    img.style.opacity = opacity;
  }
  const fit = style.objectFit === "cover" ? Math.max : Math.min;
  const width = img.offsetWidth, height = img.offsetHeight;
  const draw = () => {
    try {
      if (!img.isConnected || gl.isContextLost()) return stop();
      const rect = img.getBoundingClientRect();
      const dpr = window.devicePixelRatio;
      const w = Math.round((zoom === img ? width : rect.width) * dpr);
      const h = Math.round((zoom === img ? height : rect.height) * dpr);
      if (!w || !h || w * h > 1_000_000) return stop();
      const scale = fit(rect.width / sw, rect.height / sh) * dpr;
      if (surface.width !== w) surface.width = w;
      if (surface.height !== h) surface.height = h;
      gl.viewport(0, 0, w, h);
      gl.uniform2f(viewport, w, h);
      gl.uniform2f(image, sw * scale, sh * scale);
      gl.uniform2f(position, 0.5, top ? 0 : 0.5);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      target.transferFromImageBitmap(surface.transferToImageBitmap());
      if (!canvas.isConnected) {
        img.after(canvas);
        img.style.opacity = "0";
      }
      // Keep the last frame visible while the exact still is being decoded.
      if (isMoving()) frame = requestAnimationFrame(draw);
    } catch {
      stop();
    }
  };
  try {
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    // Texture allocation failures can set a GL error without throwing.
    if (gl.getError() !== gl.NO_ERROR) {
      stop();
      return;
    }
    draw();
  } catch {
    stop();
  }
  return stop;
}
