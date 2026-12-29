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
#ifdef DIRECTIONAL
    // The first eight channels see the axes, the last four see the diagonals.
    // All three groups contribute at the centre. Skip the other weights on export.
    static const int3 sites[15] = {
        int3(-1,-1,2), int3(0,-1,0), int3(0,-1,1), int3(1,-1,2),
        int3(-1, 0,0), int3(-1,0,1), int3(0,0,0), int3(0,0,1), int3(0,0,2),
        int3( 1, 0,0), int3(1,0,1), int3(-1,1,2), int3(0,1,0), int3(0,1,1), int3(1,1,2)
    };
    [unroll] for (int tap = 0; tap < 15; tap++) {
        int2 p = clamp(pos + sites[tap].xy, 0, int2(w,h)-1);
        float4 z = previous[int3(p,sites[tap].z)];
        [unroll] for (int j = 0; j < 4; j++)
            [unroll] for (int d = 0; d < C; d++)
                v[d] += weights[(tap*4+j)*C+d]*z[j];
    }
    const int inputs = 60;
#else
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
    const int inputs = 9*WIDTH;
#endif
    [unroll] for (int d = 0; d < C; d++) {
#ifdef BEGIN
        float4 b = weights[SIZE*SIZE*C+d];
#else
        float4 b = weights[inputs*C+d];
#endif
        float4 a = v[d]+b;
        v[d] = max(a,.1*a)-max(b,.1*b);
    }
#ifdef FEEDBACK
    // Two residual updates in registers. The input and both 1x1 kernels
    // remain the same, only the activation thresholds differ by step.
    const int first = (inputs+1)*C;
    const int second = first+WIDTH*C;
    float4 anchor[C];
    [unroll] for (int t = 0; t < C; t++) anchor[t] = v[t];
    [unroll] for (int step = 0; step < 2; step++) {
        float4 m[C];
        [unroll] for (int t = 0; t < C; t++) {
            float4 z = 0;
            [unroll] for (int j = 0; j < WIDTH; j++)
                z += weights[first+j*C+t]*v[j/4][j%4];
            float4 b = weights[second+WIDTH*C+step*C+t];
            m[t] = max(z+b,.1*(z+b))-max(b,.1*b);
        }
        [unroll] for (int t = 0; t < C; t++) {
            float4 z = 0;
            [unroll] for (int j = 0; j < WIDTH; j++)
                z += weights[second+j*C+t]*m[j/4][j%4];
            v[t] = anchor[t]+z;
        }
    }
#endif
    [unroll] for (int d = 0; d < C; d++) hidden[int3(pos,d)] = v[d];
}

[numthreads(16, 8, 1)]
void finish(uint3 id : SV_DispatchThreadID) {
    uint4 tile = tiles[id.z];
    if (any(id.xy >= (tile.zw & 65535))) return;
    int2 pos = tile.xy + id.xy;
    uint w, h;
    image.GetDimensions(w,h);
#ifdef FUSED
    // Read the 3x3 neighbourhood once, then perform the repeated channel
    // updates and subpixel projection locally. Offsets count float4s.
    const int first = 9*WIDTH*C;
    const int bias = first+2*WIDTH*C;
    const int gain = bias+5*C;
    const int head = gain+2*C;
    const int rgbHead = head+WIDTH;
    float4 a[C], anchor[C];
    [unroll] for (int d = 0; d < C; d++) a[d] = 0;
#else
    const int rgbHead = 9*WIDTH;
#endif
    float4 y = 0, r = 0, g = 0, b = 0;
    [unroll] for (int k = 0; k < 9; k++) {
        int2 p = clamp(pos + int2(k%3,k/3) - 1, 0, int2(w,h)-1);
        float3 rgb = image[p].rgb;
        float4 skip = weights[rgbHead+k];
        r += skip*rgb.r;
        g += skip*rgb.g;
        b += skip*rgb.b;
        [unroll] for (int s = 0; s < C; s++) {
            float4 z = previous[int3(p,s)];
            [unroll] for (int j = 0; j < 4; j++)
#ifdef FUSED
                [unroll] for (int d = 0; d < C; d++)
                    a[d] += weights[((k*C+s)*4+j)*C+d]*z[j];
#else
                y += weights[(k*C+s)*4+j]*z[j];
#endif
        }
    }
#ifdef FUSED
    [unroll] for (int d = 0; d < C; d++) {
        float4 threshold = weights[bias+d];
        float4 z = a[d]+threshold;
        anchor[d] = a[d] = max(z,.1*z)-max(threshold,.1*threshold);
    }
    [unroll] for (int i = 0; i < 4; i++) {
        float4 m[C];
        [unroll] for (int t = 0; t < C; t++) m[t] = 0;
        [unroll] for (int j = 0; j < WIDTH; j++) {
            [unroll] for (int t = 0; t < C; t++)
                m[t] += weights[first+((i%2)*WIDTH+j)*C+t]*a[j/4][j%4];
        }
        [unroll] for (int t = 0; t < C; t++) {
            if (i >= 2) m[t] += anchor[t]*weights[gain+(i-2)*C+t];
            float4 threshold = weights[bias+(i+1)*C+t];
            float4 z = m[t]+threshold;
            a[t] = max(z,.1*z)-max(threshold,.1*threshold);
        }
    }
    [unroll] for (int j = 0; j < WIDTH; j++)
        y += weights[head+j]*a[j/4][j%4];
#endif
    [unroll] for (int i = 0; i < 4; i++) {
        float3 delta = y[i]+float3(r[i],g[i],b[i]);
        correction[pos*2 + int2(i%2,i/2)] = float4((delta*511+512)/1023,0);
    }
}
