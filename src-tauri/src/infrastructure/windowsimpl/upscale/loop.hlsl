// A 64 x 64 comparison group returns the bounding box of edited pixels in
// tile-relative coordinates. The textures and all hidden states remain on GPU.
#ifdef COMPARE
cbuffer Region : register(b1) { uint4 region; };
Texture2D<float4> image : register(t0);
Texture2D<float4> prior : register(t1);
RWTexture2D<uint> bounds : register(u0);
groupshared uint left, top, right, bottom, changed, full;

bool differs(uint2 p) {
    return any(image[p + region.xy].rgb != prior[p].rgb);
}

[numthreads(16, 16, 1)]
void compare(uint3 group : SV_GroupID, uint3 tid : SV_GroupThreadID, uint i : SV_GroupIndex) {
    if (i == 0) {
        uint2 origin = group.xy * 64;
        uint2 last = min(origin + 63, region.zw - 1);
        // Opposite corners fix both extents of the exact bounding box.
        // Use actual edge coordinates for a partial right or bottom tile.
        full = differs(origin) && differs(last);
        left = top = full ? 0 : 63;
        right = full ? last.x - origin.x : 0;
        bottom = full ? last.y - origin.y : 0;
        changed = full;
    }
    GroupMemoryBarrierWithGroupSync();
    [branch] if (!full) {
        uint2 lo = 64, hi = 0;
        [unroll] for (uint y = 0; y < 64; y += 16) {
            [unroll] for (uint x = 0; x < 64; x += 16) {
                uint2 q = tid.xy + uint2(x, y);
                uint2 p = group.xy * 64 + q;
                if (all(p < region.zw) && differs(p)) {
                    lo = min(lo, q);
                    hi = max(hi, q);
                }
            }
        }
        if (lo.x < 64) {
            InterlockedMin(left, lo.x); InterlockedMin(top, lo.y);
            InterlockedMax(right, hi.x); InterlockedMax(bottom, hi.y);
            InterlockedOr(changed, 1);
        }
    }
    GroupMemoryBarrierWithGroupSync();
    if (i == 0)
        bounds[group.xy] = changed == 0 ? 0 : (1 << 24) | left | (top << 6) | (right << 12) | (bottom << 18);
}
#else
cbuffer Parameters : register(b0) {
    float4 encoder[216];
    float4 kernel[576];
    float4 decoder[4 * 208];
};
cbuffer Work : register(b1) {
    // x,y = origin. z,w = width/height. High bits store the scale and iteration.
    uint4 tiles[4096];
};
Texture2D<float4> image : register(t0);
Texture2DArray<float4> previous : register(t1);
Texture2DArray<float4> injection : register(t2);
RWTexture2DArray<float4> outputState : register(u0);
RWTexture2D<float4> correction : register(u1);

[numthreads(16, 8, 1)]
void encode(uint3 id : SV_DispatchThreadID) {
    uint4 tile = tiles[id.z];
    if (any(id.xy >= (tile.zw & 65535))) return;
    int2 pos = tile.xy + id.xy;
    uint w, h;
    image.GetDimensions(w, h);
    int start = ((tile.z >> 16) - 2) * 108;
    float4 z[4];
    [unroll] for (int j = 0; j < 4; ++j) z[j] = 0;
    [unroll] for (int k = 0; k < 9; ++k) {
        int2 p = clamp(pos + int2(k % 3, k / 3) - 1, 0, int2(w,h) - 1);
        float3 rgb = image[p].rgb;
        [unroll] for (int c = 0; c < 3; ++c)
            [unroll] for (int a = 0; a < 4; ++a)
                z[a] += encoder[start + 12*k + 4*c + a] * rgb[c];
    }
    [unroll] for (int b = 0; b < 4; ++b) outputState[int3(pos,b)] = z[b];
}

[numthreads(16, 8, 1)]
void advance(uint3 id : SV_DispatchThreadID) {
    uint4 tile = tiles[id.z];
    if (any(id.xy >= (tile.zw & 65535))) return;
    int2 pos = tile.xy + id.xy;
    uint step = tile.w >> 16;
    uint w, h;
    image.GetDimensions(w, h);
    float4 next[4], center[4];
    [unroll] for (int j = 0; j < 4; ++j) next[j] = injection[int3(pos,j)];
    [unroll] for (int k = 0; k < 9; ++k) {
        int2 p = clamp(pos + int2(k % 3, k / 3) - 1, 0, int2(w,h) - 1);
        [unroll] for (int s = 0; s < 4; ++s) {
            float4 val = previous[int3(p,s)];
#ifdef FIRST
            val = max(val, 0.1 * val);
#endif
            if (k == 4) center[s] = val;
            [unroll] for (int c = 0; c < 4; ++c)
                [unroll] for (int a = 0; a < 4; ++a)
                    next[a] += kernel[64*k + 16*s + 4*c + a] * val[c];
        }
    }
    [unroll] for (int b = 0; b < 4; ++b) {
        next[b] = 0.25*center[b] + 0.75*max(next[b], 0.1*next[b]);
        outputState[int3(pos,b)] = next[b];
    }
    // Only the selected final dispatch has a nonzero exit.
    if (step == 0) return;
    uint head = firstbithigh(step) * 208 + 64;
    [unroll] for (uint i = 0; i < 9; ++i) {
        float3 rgb = 0;
        [unroll] for (int d = 0; d < 16; ++d)
            rgb += decoder[head + 16*i + d].rgb * next[d/4][d%4];
        // Map the full signed correction to 10 bits with an exact zero.
        correction[pos * 3 + uint2(i % 3, i / 3)] = float4((rgb*511 + 512)/1023, 0);
    }
}
#endif
