// Each invocation processes one *source* pixel. Intermediate maps stay at
// source resolution in RGBA16F slices. Only the final layer writes a 2x image.
cbuffer Filter : register(b0) {
    float4 weights[9 * INPUTS * OUTPUTS / 4];
};

#if INPUTS == 1
Texture2D<float4> source : register(t0);
#else
Texture2DArray<float4> source : register(t0);
#endif

#if OUTPUTS == 4
RWTexture2D<float> result : register(u0);
#else
RWTexture2DArray<float4> result : register(u0);
#endif

[numthreads(16, 8, 1)]
void filterPixel(uint3 id : SV_DispatchThreadID) {
    uint width, height;
#if INPUTS == 1
    source.GetDimensions(width, height);
#else
    uint slices;
    source.GetDimensions(width, height, slices);
#endif
    if (id.x >= width || id.y >= height) return;

    float4 sums[OUTPUTS / 4];
    [unroll] for (int i = 0; i < OUTPUTS / 4; ++i) sums[i] = 0;
    [unroll] for (int k = 0; k < 9; ++k) {
        int2 p = clamp(int2(id.xy) + int2(k % 3, k / 3) - 1, 0, int2(width, height) - 1);
#if INPUTS == 1
        float y = dot(source.Load(int3(p, 0)).rgb, float3(0.299, 0.587, 0.114));
        [unroll] for (int j = 0; j < OUTPUTS / 4; ++j)
            sums[j] += weights[k * (OUTPUTS / 4) + j] * y;
#else
        [unroll] for (int s = 0; s < INPUTS / 4; ++s) {
            float4 value = source.Load(int4(p, s, 0));
            [unroll] for (int c = 0; c < 4; ++c) {
                [unroll] for (int j = 0; j < OUTPUTS / 4; ++j)
                    sums[j] += weights[(k * INPUTS + 4 * s + c) * (OUTPUTS / 4) + j] * value[c];
            }
        }
#endif
    }
#if OUTPUTS == 4
    uint2 base = id.xy * 2;
    result[base] = sums[0].x;
    result[base + uint2(1, 0)] = sums[0].y;
    result[base + uint2(0, 1)] = sums[0].z;
    result[base + uint2(1, 1)] = sums[0].w;
#else
    [unroll] for (int o = 0; o < OUTPUTS / 4; ++o)
        result[uint3(id.xy, o)] = max(sums[o], 0.1 * sums[o]);
#endif
}
