// Reuse the first preactivation as an anchor, add feedback on pass two
// and run the remaining three spatial layers with the same weights.
cbuffer Parameters : register(b0) {
    float4 encoder[108];
    float4 kernel[6 * 576];
};
cbuffer Heads : register(b2) { float4 projection[4 * 513]; };
cbuffer Work : register(b1) { uint4 tiles[4096]; };
Texture2D<float4> image : register(t0);
Texture2DArray<float4> previous : register(t1);
Texture2DArray<float4> anchor : register(t2);
RWTexture2DArray<float4> state : register(u0);
RWTexture2D<float4> correction : register(u1);

// Unroll the constant offsets on the latency-critical pass only.
// Fully unrolling variable indices greatly increases FXC build time.
#ifdef FIRST
#define SPATIAL [unroll]
#else
#define SPATIAL [loop]
#endif

void writeRGB(uint2 pos, float4 r, float4 g, float4 b) {
    [unroll] for (int i = 0; i < 4; ++i)
        correction[pos*2 + uint2(i%2,i/2)] = float4(r[i],g[i],b[i],0);
}

[numthreads(16, 8, 1)]
void update2(uint3 id : SV_DispatchThreadID) {
    uint4 tile = tiles[id.z];
    if (any(id.xy >= (tile.zw & 65535))) return;
    int2 pos = tile.xy + id.xy;
#ifdef FIRST
    const uint stage = 1;
#else
    uint stage = tile.w >> 16;
#endif
    uint layer = stage == 7 ? 4 : (stage % 6 == 5 ? 5 : (stage - 1) % 6);
    uint w, h, slices;
    previous.GetDimensions(w, h, slices);
    float4 v[4];
    [unroll] for (int j = 0; j < 4; ++j)
        v[j] = stage == 7 ? anchor[int3(pos,j)] : 0;
    SPATIAL for (uint k = 0; k < 9; ++k) {
        int2 p = clamp(pos + int2(k%3, k/3) - 1, 0, int2(w,h) - 1);
        SPATIAL for (uint s = 0; s < 4; ++s) {
            float4 a = previous[int3(p,s)];
            if (stage <= 2) a = max(a, 0.1*a);
            [unroll] for (int c = 0; c < 4; ++c)
                [unroll] for (int d = 0; d < 4; ++d)
                    v[d] += kernel[layer*576 + 64*k + 16*s + 4*c + d]*a[c];
        }
    }
    [unroll] for (int b = 0; b < 4; ++b) {
        float4 activated = max(v[b], 0.1*v[b]);
        state[int3(pos,b)] = stage == 1 ? v[b] : activated;
    }
}

[numthreads(16, 8, 1)]
void decode2(uint3 id : SV_DispatchThreadID) {
    uint4 tile = tiles[id.z];
    if (any(id.xy >= (tile.zw & 65535))) return;
    int2 pos = tile.xy + id.xy;
#ifdef FIRST
    const uint stage = 1;
#else
    uint stage = tile.w >> 16;
#endif
    uint head = (stage <= 2 ? stage - 1 : (stage == 6 ? 2 : 3))*513;
    uint w, h, slices;
    previous.GetDimensions(w, h, slices);
    float4 rgb[3];
    rgb[0] = rgb[1] = rgb[2] = 0;
    SPATIAL for (uint k = 0; k < 9; ++k) {
        int2 p = clamp(pos + int2(k%3, k/3) - 1, 0, int2(w,h) - 1);
        float3 raw = image[p].rgb;
        [unroll] for (int j = 0; j < 3; ++j)
            [unroll] for (int color = 0; color < 3; ++color)
                rgb[color] += projection[head + 432 + 9*k + 3*j + color]*raw[j];
        SPATIAL for (uint s = 0; s < 4; ++s) {
            float4 a = previous[int3(p,s)];
            if (stage == 1) a = max(a, 0.1*a);
            [unroll] for (int i = 0; i < 4; ++i)
                [unroll] for (int c = 0; c < 3; ++c)
                    rgb[c] += projection[head + 48*k + 12*s + 3*i + c]*a[i];
        }
    }
    writeRGB(pos, rgb[0], rgb[1], rgb[2]);
}
