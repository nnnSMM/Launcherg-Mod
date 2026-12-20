// Magic Kernel Sharp 2021, expressed as quadratics around each integer tap.
// Reference: https://github.com/libvips/libvips/blob/master/libvips/resample/templates.h
export function mks2021(distance: number) {
  const x = Math.abs(distance);
  if (x >= 4.5) return 0;
  const tap = Math.round(x);
  const t = x - tap;
  switch (tap) {
    case 0: return (577 - 956 * t * t) / 576;
    case 1: return (140 * t - 99) * t / 144;
    case 2: return (17 - 24 * t) * t / 144;
    case 3: return (4 * t - 3) * t / 144;
    default: return -((2 * t - 1) ** 2) / 1152;
  }
}

function axis(source: number, target: number, step = source / target) {
  return Array.from({ length: target }, (_, i) => {
    const center = (i + 0.5 - target / 2) * step + (source - 1) / 2;
    if (center < -0.5 || center >= source - 0.5) {
      return { start: 0, weights: new Float32Array(0) };
    }
    const start = Math.max(0, Math.ceil(center - step * 4.5));
    const end = Math.min(source, Math.floor(center + step * 4.5) + 1);
    const weights = new Float32Array(end - start);
    let sum = 0;
    for (let j = start; j < end; j++) {
      sum += weights[j - start] = mks2021((j - center) / step);
    }
    for (let j = 0; j < weights.length; j++) weights[j] /= sum;
    return { start, weights };
  });
}

// Keep premultiplied colours and negative lobes in float until both passes finish.
export function resizeCover(source: ImageData, width: number, height: number, sourceStep?: number) {
  const { data, width: sw, height: sh } = source;
  const columns = axis(sw, width, sourceStep);
  const rows = axis(sh, height, sourceStep);
  const temp = new Float32Array(width * sh * 4);
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < width; x++) {
      const { start, weights } = columns[x];
      let r = 0, g = 0, b = 0, a = 0;
      let p = (y * sw + start) * 4;
      for (let i = 0; i < weights.length; i++, p += 4) {
        const w = weights[i] * data[p + 3];
        r += data[p] * w;
        g += data[p + 1] * w;
        b += data[p + 2] * w;
        a += w;
      }
      const dest = (y * width + x) * 4;
      temp[dest] = r;
      temp[dest + 1] = g;
      temp[dest + 2] = b;
      temp[dest + 3] = a;
    }
  }
  const output = new ImageData(width, height);
  for (let y = 0; y < height; y++) {
    const { start, weights } = rows[y];
    for (let x = 0; x < width; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      let p = (start * width + x) * 4;
      for (let i = 0; i < weights.length; i++, p += width * 4) {
        const w = weights[i];
        r += temp[p] * w;
        g += temp[p + 1] * w;
        b += temp[p + 2] * w;
        a += temp[p + 3] * w;
      }
      if (a <= 0) continue;
      const dest = (y * width + x) * 4;
      output.data[dest] = r / a;
      output.data[dest + 1] = g / a;
      output.data[dest + 2] = b / a;
      output.data[dest + 3] = a;
    }
  }
  return output;
}
