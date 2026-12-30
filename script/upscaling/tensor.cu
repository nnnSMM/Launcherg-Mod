// Launcherg 1920x1080 -> 3840x2160. The launch grid uses 128 threads per
// block. Packed tensors are [group of 16 channels][y][x][lane % 4]. Each
// uint2 holds two channels from the low half and two from the high half.
// Keep these layouts in sync with tensor.py and gpu/recurrent/tensor.rs.
typedef unsigned int uint;
#define FN __device__ __forceinline__

constexpr int W = 1920, H = 1080, ROWS = 96, N = W * ROWS;
// Keep the current band and the 12 rows still needed by later layers.
FN int band(int y) { return (y % ROWS) * W; }
FN int clampX(int x) { return min(W - 1, max(x, 0)); }
FN int clampY(int y) { return min(H - 1, max(y, 0)); }
FN float3 rgb(uint v) {
    return make_float3(float((v >> 16) & 255) * (1.f / 255),
                       float((v >> 8) & 255) * (1.f / 255),
                       float(v & 255) * (1.f / 255));
}

FN uint halves(float x, float y) {
    uint r;
    asm("cvt.rn.f16x2.f32 %0,%1,%2;" : "=r"(r) : "f"(y), "f"(x));
    return r;
}

FN float channel(uint word, int phase) {
    float r;
    unsigned short v = (unsigned short)(word >> ((phase & 1) * 16));
    asm("cvt.f32.f16 %0,%1;" : "=f"(r) : "h"(v));
    return r;
}

FN uint madd(uint a, uint b, uint c) {
    uint d;
    asm("fma.rn.f16x2 %0,%1,%2,%3;" : "=r"(d) : "r"(a), "r"(b), "r"(c));
    return d;
}

FN uint plus(uint a, uint b) {
    uint c;
    asm("add.rn.f16x2 %0,%1,%2;" : "=r"(c) : "r"(a), "r"(b));
    return c;
}

// FP16 pair (0.1, 0.1). Subtract the activation at zero in the correction.
constexpr uint LEAK = 0x2e662e66u;
FN uint act(uint a, uint bias, uint offset) {
    uint c = plus(a, bias), d, e;
    asm("mul.rn.f16x2 %0,%1,%2;" : "=r"(d) : "r"(c), "r"(LEAK));
    asm("max.f16x2 %0,%1,%2;" : "=r"(e) : "r"(c), "r"(d));
    return plus(e, offset);
}

// One warp multiplies sixteen pixels by eight filters. Two instructions
// cover a group of sixteen output channels. All lanes participate.
FN void mma(uint2 a, uint2 b, uint2 w, uint &lo, uint &hi) {
    asm("mma.sync.aligned.m16n8k16.row.col.f16.f16.f16.f16 "
        "{%0,%1}, {%2,%3,%4,%5}, {%6,%7}, {%0,%1};"
        : "+r"(lo), "+r"(hi) : "r"(a.x), "r"(b.x), "r"(a.y), "r"(b.y), "r"(w.x), "r"(w.y));
}

FN void linear(uint4 w, uint2 a, uint2 b, uint2 &p, uint2 &q) {
    mma(a, b, make_uint2(w.x, w.y), p.x, q.x);
    mma(a, b, make_uint2(w.z, w.w), p.y, q.y);
}

extern "C" { __constant__ float front_w96[28 * 32]; }
extern "C" __global__ void encode(const uint * __restrict__ pixels,
                                  uint2 * __restrict__ dst, int start) {
    int x = blockIdx.x * blockDim.x + threadIdx.x;
    int y = int(blockIdx.y) + start;
    if (y < 0 || y >= H || x >= W) return;
    float z[32];
    #pragma unroll
    for (int i = 0; i < 32; ++i) z[i] = front_w96[27 * 32 + i];
    #pragma unroll
    for (int t = 0; t < 9; t++) {
        int pos = clampY(y + t / 3 - 1) * W + clampX(x + t % 3 - 1);
        float3 a = rgb(pixels[pos]);
        #pragma unroll
        for (int i = 0; i < 32; i++) {
            z[i] += a.x * front_w96[96 * t + i];
            z[i] += a.y * front_w96[96 * t + 32 + i];
            z[i] += a.z * front_w96[96 * t + 64 + i];
        }
    }
    #pragma unroll
    for (int i = 0; i < 32; i++) z[i] = fmaxf(.1f * z[i], z[i]);
    #pragma unroll
    for (int j = 0; j < 2; j++) {
        #pragma unroll
        for (int r = 0; r < 4; r++) {
            int i = j * 16 + r * 2;
            dst[(j * N + band(y) + x) * 4 + r] =
                make_uint2(halves(z[i], z[i + 1]), halves(z[i + 8], z[i + 9]));
        }
    }
}

// R counts groups of eight adjacent pixels. K and J count input and
// output blocks of 16 channels. Clamp at the image edge, never at a band.
template<int R, int K, int J>
FN void conv(int y, int x, const uint2 * __restrict__ src,
             const uint4 * __restrict__ coeff, uint2 (&acc)[R][J]) {
    const int lane = threadIdx.x & 31;
    #pragma unroll
    for (int t = 0; t < 9; t++) {
        int yy = clampY(y + t / 3 - 1);
        #pragma unroll
        for (int k = 0; k < K; k++) {
            uint2 a[R];
            #pragma unroll
            for (int r = 0; r < R; ++r) {
                int xx = clampX(x + r * 8 + t % 3 - 1);
                a[r] = src[(k * N + band(yy) + xx) * 4 + (lane & 3)];
            }
            #pragma unroll
            for (int j = 0; j < J; ++j) {
                uint4 w = coeff[((t * K + k) * J + j) * 32 + lane];
                #pragma unroll
                for (int r = 0; r < R; r += 2)
                    linear(w, a[r], a[r + 1], acc[r][j], acc[r + 1][j]);
            }
        }
    }
}

#ifndef BODY_LAYERS
#define BODY_LAYERS 10
#endif
constexpr int BODY = 16 * 2 * 2 * 32 + 4; // Four 16-byte bias vectors
constexpr int DECODER = 9 * 2 * 32 + 2;
FN int firstColumn(int pixels) {
    return (blockIdx.x * blockDim.x / 32 + threadIdx.x / 32) * pixels;
}

FN uint2 sum2(uint2 a, uint2 b) {
    return make_uint2(plus(a.x, b.x), plus(a.y, b.y));
}

FN uint2 diff2(uint2 a, uint2 b) {
    uint2 c;
    asm("sub.rn.f16x2 %0,%1,%2;" : "=r"(c.x) : "r"(a.x), "r"(b.x));
    asm("sub.rn.f16x2 %0,%1,%2;" : "=r"(c.y) : "r"(a.y), "r"(b.y));
    return c;
}

// One dimension of the Winograd F(2, 3) input and output transforms.
// The filter transform is applied once in tensor.py.
FN void transform(uint2 (&a)[4]) {
    uint2 p = diff2(a[0], a[2]), s = diff2(a[1], a[3]);
    uint2 q = sum2(a[1], a[2]), r = diff2(a[2], a[1]);
    a[0] = p;
    a[1] = q;
    a[2] = r;
    a[3] = s;
}
FN void inverse(uint2 (&a)[4]) {
    a[0] = sum2(sum2(a[0], a[1]), a[2]);
    a[1] = diff2(diff2(a[1], a[2]), a[3]);
}

// A warp handles sixteen 2x2 tiles in a 32x2 strip. The two halves
// process eight tiles each, sharing filters. The 4x4 transforms stay
// in registers. Only the final activated 2x2 values go into the ring.
extern "C" __global__ void body(const uint2 * __restrict__ src, uint2 * __restrict__ dst,
                                const uint4 * __restrict__ weights, int start, int step) {
    const int lane = threadIdx.x & 31, pair = lane & 3;
    const int y = int(blockIdx.y) * 2 + start;
    if (y >= H || y + 1 < 0) return;
    const int x = firstColumn(32) + (lane >> 2) * 2;
    const uint4 *w = weights + step * BODY;
    uint2 result[2][2][4][2], skip[2][2][2][2];
    #pragma unroll
    for (int i = 0; i < 4; i++) {
        uint2 acc[2][2][4] = {};
        #pragma unroll
        for (int k = 0; k < 2; k++) {
            uint2 p[2][4];
            #pragma unroll
            for (int r = 0; r < 2; r++) {
                #pragma unroll
                for (int j = 0; j < 4; j++) {
                    int xx = clampX(x - 1 + j + 16 * r);
                    // Evaluate only row i of the vertical input transform.
                    int y1 = clampY(y + (i == 0 ? -1 : 0));
                    int y2 = clampY(y + (i == 3 ? 2 : 1));
                    uint2 a = src[(k * N + band(y1) + xx) * 4 + pair];
                    uint2 b = src[(k * N + band(y2) + xx) * 4 + pair];
                    // Both center rows are already in registers at i=1.
                    if (i == 1 && (j == 1 || j == 2)) {
                        skip[k][r][j - 1][0] = a;
                        skip[k][r][j - 1][1] = b;
                    }
                    p[r][j] = i == 1 ? sum2(a, b) : (i == 2 ? diff2(b, a) : diff2(a, b));
                }
                transform(p[r]);
            }
            #pragma unroll
            for (int j = 0; j < 4; j++) {
                #pragma unroll
                for (int m = 0; m < 2; m++) {
                    uint4 wt = w[(((4 * i + j) * 2 + k) * 2 + m) * 32 + lane];
                    linear(wt, p[0][j], p[1][j], acc[0][m][j], acc[1][m][j]);
                }
            }
        }
        #pragma unroll
        for (int r = 0; r < 2; r++) {
            #pragma unroll
            for (int m = 0; m < 2; m++) {
                inverse(acc[r][m]);
                #pragma unroll
                for (int u = 0; u < 2; u++) result[r][m][i][u] = acc[r][m][u];
            }
        }
    }
    #pragma unroll
    for (int m = 0; m < 2; m++) {
        uint2 bias = ((const uint2*)(w + BODY - 4))[4 * m + pair];
        #pragma unroll
        for (int r = 0; r < 2; r++) {
            #pragma unroll
            for (int u = 0; u < 2; u++) {
                uint2 v[4];
                #pragma unroll
                for (int i = 0; i < 4; i++) v[i] = result[r][m][i][u];
                inverse(v);
                #pragma unroll
                for (int t = 0; t < 2; t++) {
                    if (y + t < 0 || y + t >= H) continue;
                    int at = (m * N + band(y + t) + x + 16 * r + u) * 4 + pair;
                    uint2 p = sum2(v[t], bias), center = skip[m][r][u][t];
                    dst[at] = make_uint2(act(madd(p.x, LEAK, center.x), 0, 0),
                                         act(madd(p.y, LEAK, center.y), 0, 0));
                }
            }
        }
    }
}

extern "C" __global__ void decode(const uint2 * __restrict__ src, uint2 * __restrict__ dst,
                                  const uint4 * __restrict__ weights,
                                  const uint * __restrict__ pixels, int start) {
    const int lane = threadIdx.x & 31;
    const int y = int(blockIdx.y) + start, col = firstColumn(32);
    if (y < 0 || y >= H || col >= W) return;
    const int x = col + (lane >> 2), pair = lane & 3;
    const uint4 *w = weights + BODY_LAYERS * BODY;
    uint2 acc[4][1];
    #pragma unroll
    for (int r = 0; r < 4; r++) acc[r][0] = ((const uint2*)(w + DECODER - 2))[pair];
    conv<4, 2, 1>(y, x, src, w, acc);
    #pragma unroll
    for (int r = 0; r < 4; r++) {
        int pos = y * W + x + 8 * r;
        float3 c = rgb(pixels[pos]);
        uint2 v = acc[r][0];
        // Channels 12..14 are the original RGB for the correction pass.
        if (pair == 2) v.y = halves(c.x, c.y);
        if (pair == 3) v.y = halves(c.z, 0);
        dst[(band(y) + x + 8 * r) * 4 + pair] = v;
    }
}

FN uint2 adjust(uint2 a, uint4 b) {
    return make_uint2(act(a.x, b.x, b.z), act(a.y, b.y, b.w));
}

// Each of four adjacent lanes now holds one output phase. Match their
// mean to the source before clipping and conversion to RGBA8.
FN uint matchMean(uint shift, float u, float center) {
    float v = u + __shfl_xor_sync(0xffffffffu, u, 1, 4);
    v += __shfl_xor_sync(0xffffffffu, v, 2, 4);
    return __float2uint_rn(__saturatef(center + u - .25f * v) * 255.f) << shift;
}

FN float bilinear(float a, float b, float c, float d) {
    return .0625f * (9.f * a + 3.f * (b + c) + d);
}

extern "C" __global__ void finish(const uint2 * __restrict__ src, uint * __restrict__ dst,
                                  const uint4 * __restrict__ weights,
                                  const uint * __restrict__ pixels, int start) {
    int y = int(blockIdx.y) + start;
    int lane = threadIdx.x & 31, col = firstColumn(32);
    if (y < 0 || y >= H || col >= W) return;
    int x = col + (lane >> 2), pair = lane & 3;
    const uint4 *enc = weights + BODY_LAYERS * BODY + DECODER;
    const uint4 *core = enc + 9 * 32;
    const uint4 *head = core + 32;
    const uint4 *bias = head + 32;
    const uint2 *gain = (const uint2*)(bias + 12);
    uint2 a[4][1] = {};
    conv<4, 1, 1>(y, x, src, enc, a);
    // Reuse the pointwise layer twice, adding the initial features to
    // the second update. Only the activation offsets differ.
    #pragma unroll
    for (int i = 0; i < 4; i += 2) {
        uint2 p = adjust(a[i][0], bias[pair]), q = adjust(a[i + 1][0], bias[pair]);
        uint2 u = {}, v = {};
        linear(core[lane], p, q, u, v);
        uint2 s = p, t = q;
        linear(core[lane], adjust(u, bias[pair + 4]), adjust(v, bias[pair + 4]), s, t);
        uint2 b = {}, d = {};
        linear(head[lane], adjust(s, bias[pair + 8]), adjust(t, bias[pair + 8]), b, d);
        a[i][0] = b;
        a[i + 1][0] = d;
    }
    #pragma unroll
    for (int i = 0; i < 4; i++) {
        int xx = x + 8 * i, pos = y * W + xx;
        uint2 s = src[(band(y) + xx) * 4 + pair];
        uint f0 = madd(s.x, gain[pair].x, a[i][0].x);
        uint f1 = madd(s.y, gain[pair].y, a[i][0].y);
        float red = channel(__shfl_sync(0xffffffffu, f0, pair >> 1, 4), pair);
        float green = channel(__shfl_sync(0xffffffffu, f0, 2 + (pair >> 1), 4), pair);
        float blue = channel(__shfl_sync(0xffffffffu, f1, pair >> 1, 4), pair);
        int hx = clampX(xx + 2 * (pair & 1) - 1), hy = clampY(y + 2 * (pair >> 1) - 1);
        float3 p = rgb(pixels[pos]), q = rgb(pixels[y * W + hx]);
        float3 r = rgb(pixels[hy * W + xx]), d = rgb(pixels[hy * W + hx]);
        uint rgba = matchMean(0, bilinear(p.x, q.x, r.x, d.x) + red, p.x)
                  | matchMean(8, bilinear(p.y, q.y, r.y, d.y) + green, p.y)
                  | matchMean(16, bilinear(p.z, q.z, r.z, d.z) + blue, p.z)
                  | 0xff000000u;
        dst[(y * 2 + pair / 2) * W * 2 + xx * 2 + pair % 2] = rgba;
    }
}
