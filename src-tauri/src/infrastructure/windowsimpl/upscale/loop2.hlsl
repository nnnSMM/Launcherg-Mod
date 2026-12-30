// Bind one set of weights per dispatch so FXC can use constant offsets.
cbuffer Parameters : register(b0) {
    float4 kernel[576];
#ifndef FIRST
    float4 shift[4];
#endif
};
cbuffer Work : register(b1) { uint4 tiles[4096]; };
Texture2D<float4> image : register(t0);
Texture2DArray<float4> previous : register(t1);
Texture2DArray<float4> anchor : register(t2);
RWTexture2DArray<float4> state : register(u0);
RWTexture2D<float4> correction : register(u1);

[numthreads(16, 8, 1)]
void update2(uint3 id : SV_DispatchThreadID) {
    uint4 tile = tiles[id.z];
    if (any(id.xy >= (tile.zw & 65535))) return;
    int2 pos = tile.xy + id.xy;
    uint w, h, slices;
    previous.GetDimensions(w, h, slices);
    float4 v[4];
    [unroll] for (int j = 0; j < 4; ++j)
#ifdef FEEDBACK
        v[j] = anchor[int3(pos,j)];
#else
        v[j] = 0;
#endif
    [unroll] for (uint k = 0; k < 9; ++k) {
        int2 p = clamp(pos + int2(k%3, k/3) - 1, 0, int2(w,h) - 1);
        [unroll] for (uint s = 0; s < 4; ++s) {
            float4 a = previous[int3(p,s)];
#if defined(FIRST) || defined(SECOND)
            a = max(a, 0.1*a);
#endif
            [unroll] for (int c = 0; c < 4; ++c)
                [unroll] for (int d = 0; d < 4; ++d)
                    v[d] += kernel[64*k + 16*s + 4*c + d]*a[c];
        }
    }
    [unroll] for (int b = 0; b < 4; ++b) {
#ifndef FIRST
        // Learn where each feature changes slope, keeping flat regions at zero.
        float4 x = v[b] + shift[b];
        v[b] = max(x, 0.1*x) - max(shift[b], 0.1*shift[b]);
#endif
        state[int3(pos,b)] = v[b];
    }
}

[numthreads(16, 8, 1)]
void decode2(uint3 id : SV_DispatchThreadID) {
    uint4 tile = tiles[id.z];
    if (any(id.xy >= (tile.zw & 65535))) return;
    int2 pos = tile.xy + id.xy;
    uint w, h, slices;
    previous.GetDimensions(w, h, slices);
    float4 rgb[3];
    rgb[0] = rgb[1] = rgb[2] = 0;
    float3 center = image[pos].rgb;
    float4 moment = 0, y = 0;
    [unroll] for (uint k = 0; k < 9; ++k) {
        int2 p = clamp(pos + int2(k%3, k/3) - 1, 0, int2(w,h) - 1);
        float3 raw = image[p].rgb;
        if (k % 2 == 1) moment += colorMoment(raw - center);
        [unroll] for (int j = 0; j < 3; ++j)
            [unroll] for (int color = 0; color < 3; ++color)
                rgb[color] += kernel[144 + 9*k + 3*j + color]*raw[j];
        [unroll] for (uint s = 0; s < 4; ++s) {
            float4 a = previous[int3(p,s)];
            [unroll] for (int i = 0; i < 4; ++i)
                y += kernel[16*k + 4*s + i]*a[i];
        }
    }
    float3 gainRGB = colorGain(moment);
    [unroll] for (int i = 0; i < 4; ++i) {
        float3 delta = y[i]*gainRGB + float3(rgb[0][i],rgb[1][i],rgb[2][i]);
        correction[pos*2 + uint2(i%2,i/2)] = float4((delta*511 + 512)/1023,0);
    }
}
