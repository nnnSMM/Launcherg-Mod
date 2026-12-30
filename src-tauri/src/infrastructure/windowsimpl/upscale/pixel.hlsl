// 2x2 box reconstruction. build.rs specializes the float4 weights emitted
// by pixel_loop.py. One thread computes all four phases of an input pixel.
#define C (WIDTH/4)
#define E (2*C)
cbuffer Work : register(b1) { uint4 tiles[4096]; };
Texture2D<float4> image : register(t0);
RWTexture2D<float4> correction : register(u1);
#ifdef BRIDGE
Texture2DArray<float4> previous : register(t1);
RWTexture2DArray<float4> state : register(u0);
#endif

// Offsets count float4s. Only bridge8 exchanges spatial features in FP16.
static const int projection = 27*E;
#ifdef BRIDGE
static const int encoder = projection + 2*WIDTH + 2;
static const int core = encoder + 9*4*C;
#else
static const int core = projection + 2*WIDTH*C;
#endif
static const int bias = core + 2*WIDTH*C;
static const int slope = bias + 5*C;
static const int gain = slope + 5*C;
static const int head = gain + 4*C;
static const int skip = head + WIDTH;

float4 activate(float4 x, float4 b, float4 s) {
    return x + (s - 1)*(min(x + b, 0) - min(b, 0));
}

void patch(int2 pos, int2 hi, out float4 feature[E]) {
    [unroll] for (int f = 0; f < E; f++) feature[f] = 0;
    [unroll] for (int k = 0; k < 25; k++) {
        int2 p = clamp(pos + int2(k%5, k/5) - 2, 0, hi);
        float value = dot(image[p].rgb, float3(.299, .587, .114));
        [unroll] for (int i = 0; i < E; i++)
            feature[i] += weights[k*E+i]*value;
    }
    [unroll] for (int a = 0; a < E; a++)
        feature[a] = activate(feature[a], weights[25*E+a], weights[26*E+a]);
}

#ifdef BRIDGE
[numthreads(16, 8, 1)]
void compress(uint3 id : SV_DispatchThreadID) {
    uint4 tile = tiles[id.z];
    if (any(id.xy >= (tile.zw & 65535))) return;
    int2 pos = tile.xy + id.xy;
    uint w, h;
    image.GetDimensions(w, h);
    float4 feature[E];
    patch(pos, int2(w, h)-1, feature);
    float4 z = 0;
    [unroll] for (int j = 0; j < 2*WIDTH; j++)
        z += feature[j/4][j%4]*weights[projection+j];
    state[int3(pos,0)] = activate(z, weights[encoder-2], weights[encoder-1]);
}
#endif

[numthreads(16, 8, 1)]
void resolve(uint3 id : SV_DispatchThreadID) {
    uint4 tile = tiles[id.z];
    if (any(id.xy >= (tile.zw & 65535))) return;
    int2 pos = tile.xy + id.xy;
    uint w, h;
    image.GetDimensions(w, h);
    int2 hi = int2(w, h) - 1;
    float3 center = image[pos].rgb;
    float4 moment = 0, r = 0, g = 0, b = 0;
    float4 v[C], anchor[C];
    [unroll] for (int d = 0; d < C; d++) v[d] = 0;
    [unroll] for (int tap = 0; tap < 9; tap++) {
        int2 p = clamp(pos + int2(tap%3, tap/3) - 1, 0, hi);
        float3 rgb = image[p].rgb;
        if (tap % 2 == 1) moment += colorMoment(rgb - center);
        r += weights[skip+tap]*rgb.r;
        g += weights[skip+tap]*rgb.g;
        b += weights[skip+tap]*rgb.b;
#ifdef BRIDGE
        float4 z = previous[int3(p,0)];
        [unroll] for (int j = 0; j < 4; j++)
            [unroll] for (int c = 0; c < C; c++)
                v[c] += z[j]*weights[encoder+(tap*4+j)*C+c];
#endif
    }
#ifndef BRIDGE
    float4 feature[E];
    patch(pos, hi, feature);
    [unroll] for (int u = 0; u < 2*WIDTH; u++)
        [unroll] for (int c = 0; c < C; c++)
            v[c] += feature[u/4][u%4]*weights[projection+u*C+c];
#endif
    [unroll] for (int i = 0; i < C; i++)
        anchor[i] = v[i] = activate(v[i], weights[bias+i], weights[slope+i]);

    // Two iterations of the same pair of 1x1 layers. Each use has a
    // separate activation and a learned injection of the initial state.
    [unroll] for (int t = 0; t < 4; t++) {
        float4 next[C];
        [unroll] for (int m = 0; m < C; m++) {
            float4 z = 0;
            [unroll] for (int channel = 0; channel < WIDTH; channel++)
                z += v[channel/4][channel%4]*weights[core+((t%2)*WIDTH+channel)*C+m];
            z += anchor[m]*weights[gain+t*C+m];
            int offset = (t+1)*C+m;
            next[m] = activate(z, weights[bias+offset], weights[slope+offset]);
        }
        [unroll] for (int n = 0; n < C; n++) v[n] = next[n];
    }
    float4 y = 0;
    [unroll] for (int q = 0; q < WIDTH; q++)
        y += v[q/4][q%4]*weights[head+q];

    float3 color = colorGain(moment);
    [unroll] for (int phase = 0; phase < 4; phase++) {
        float3 delta = y[phase]*color + float3(r[phase],g[phase],b[phase]);
        correction[pos*2 + int2(phase%2,phase/2)] = float4((delta*511+512)/1023, 0);
    }
}
