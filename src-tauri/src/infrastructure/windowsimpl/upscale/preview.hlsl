// A luminance network and a shared high-pass RGB skip for the shorter 2x budgets.
cbuffer Parameters : register(b0) { float4 weights[580]; };
cbuffer Work : register(b1) { uint4 tiles[4096]; };
Texture2D<float4> image : register(t0);
Texture2DArray<float4> previous : register(t1);
RWTexture2DArray<float4> hidden : register(u0);
RWTexture2D<float4> correction : register(u1);
#define C (WIDTH/4)

[numthreads(16, 8, 1)]
void feature(uint3 id : SV_DispatchThreadID) {
    uint4 tile = tiles[id.z];
    if (any(id.xy >= (tile.zw & 65535))) return;
    int2 pos = tile.xy + id.xy;
    uint w, h;
    image.GetDimensions(w,h);
    float4 v[C];
    [unroll] for (int d = 0; d < C; d++) v[d] = 0;
    [unroll] for (int k = 0; k < SIZE*SIZE; k++) {
        int2 p = clamp(pos + int2(k%SIZE, k/SIZE) - SIZE/2, 0, int2(w,h)-1);
#ifdef BEGIN
        float y = dot(image[p].rgb, float3(.299,.587,.114));
        [unroll] for (int d = 0; d < C; d++) v[d] += weights[k*C+d]*y;
#else
        [unroll] for (int s = 0; s < C; s++) {
            float4 z = previous[int3(p,s)];
            [unroll] for (int j = 0; j < 4; j++)
                [unroll] for (int d = 0; d < C; d++)
                    v[d] += weights[((k*C+s)*4+j)*C+d]*z[j];
        }
#endif
    }
    [unroll] for (int d = 0; d < C; d++) {
#ifdef BEGIN
        float4 b = weights[SIZE*SIZE*C+d];
#else
        float4 b = weights[9*WIDTH*C+d];
#endif
        float4 a = v[d]+b;
        hidden[int3(pos,d)] = max(a,.1*a)-max(b,.1*b);
    }
}

[numthreads(16, 8, 1)]
void finish(uint3 id : SV_DispatchThreadID) {
    uint4 tile = tiles[id.z];
    if (any(id.xy >= (tile.zw & 65535))) return;
    int2 pos = tile.xy + id.xy;
    uint w, h;
    image.GetDimensions(w,h);
    float4 y = 0, r = 0, g = 0, b = 0;
    [unroll] for (int k = 0; k < 9; k++) {
        int2 p = clamp(pos + int2(k%3,k/3) - 1, 0, int2(w,h)-1);
        float3 rgb = image[p].rgb;
        float4 skip = weights[9*WIDTH+k];
        r += skip*rgb.r;
        g += skip*rgb.g;
        b += skip*rgb.b;
        [unroll] for (int s = 0; s < C; s++) {
            float4 z = previous[int3(p,s)];
            [unroll] for (int j = 0; j < 4; j++)
                y += weights[(k*C+s)*4+j]*z[j];
        }
    }
    [unroll] for (int i = 0; i < 4; i++) {
        float3 delta = y[i]+float3(r[i],g[i],b[i]);
        correction[pos*2 + int2(i%2,i/2)] = float4((delta*511+512)/1023,0);
    }
}
