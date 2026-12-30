// A luminance network and a shared high-pass RGB skip for the shorter 2x budgets.
#ifndef PROJECT
cbuffer Parameters : register(b0) { float4 weights[580]; };
#endif
cbuffer Work : register(b1) { uint4 tiles[4096]; };
Texture2D<float4> image : register(t0);
Texture2DArray<float4> previous : register(t1);
RWTexture2DArray<float4> hidden : register(u0);
RWTexture2D<float4> correction : register(u1);
#define C (WIDTH/4)

#ifdef PROJECT
// Learn one negative slope per channel. Subtract the response at zero
// so that a flat patch remains flat, including slopes outside [0, 1].
float4 shifted(float4 v, float4 bias, float4 slope) {
    return v + (slope - 1)*(min(v + bias, 0) - min(bias, 0));
}
#endif

#ifndef GUIDE
[numthreads(16, 8, 1)]
void feature(uint3 id : SV_DispatchThreadID) {
    uint4 tile = tiles[id.z];
    if (any(id.xy >= (tile.zw & 65535))) return;
    int2 pos = tile.xy + id.xy;
    uint w, h;
    image.GetDimensions(w,h);
    float4 v[C];
#ifdef PROJECT
    // 5x5 -> 16, then 16 -> 8. Keep the 16 responses in registers.
    const int projection = (SIZE*SIZE+1)*C;
    const int offset = projection + WIDTH*2;
#endif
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
#ifdef PROJECT
        v[d] = shifted(v[d], b, weights[offset+2+d]);
#else
        float4 a = v[d]+b;
        v[d] = max(a,.1*a)-max(b,.1*b);
#endif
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
#ifdef PROJECT
    [unroll] for (int group = 0; group < 2; group++) {
        float4 sum = 0;
        [unroll] for (int channel = 0; channel < WIDTH; channel++)
            sum += v[channel/4][channel%4]*weights[projection+channel*2+group];
        hidden[int3(pos,group)] = shifted(sum, weights[offset+group], weights[offset+2+C+group]);
    }
#else
    [unroll] for (int d = 0; d < C; d++) hidden[int3(pos,d)] = v[d];
#endif
}
#endif

#if !defined(PROJECT) || defined(GUIDE)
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
#ifdef PROJECT
    const int slope = gain+2*C;
    const int head = slope+5*C;
#else
    const int head = gain+2*C;
#endif
#ifdef GUIDE
    // Four spatial responses share the same texture loads as the encoder.
    // Keep them in registers through the first pair of updates and the head.
    const int spatial = head+WIDTH;
    const int router = spatial+5*WIDTH;
    const int detail = router+2*4*C;
    const int rgbHead = detail+4;
    float4 guide = 0;
#else
    const int rgbHead = head+WIDTH;
#endif
    float4 a[C], anchor[C];
    [unroll] for (int d = 0; d < C; d++) a[d] = 0;
#else
    const int rgbHead = 9*WIDTH;
#endif
    float4 y = 0, r = 0, g = 0, b = 0;
    float3 center = image[pos].rgb;
    float4 moment = 0;
    [unroll] for (int k = 0; k < 9; k++) {
        int2 p = clamp(pos + int2(k%3,k/3) - 1, 0, int2(w,h)-1);
        float3 rgb = image[p].rgb;
        if (k % 2 == 1) moment += colorMoment(rgb - center);
        float4 skip = weights[rgbHead+k];
        r += skip*rgb.r;
        g += skip*rgb.g;
        b += skip*rgb.b;
        [unroll] for (int s = 0; s < C; s++) {
            float4 z = previous[int3(p,s)];
#ifdef GUIDE
            // Top, left, centre, right, bottom, packed in that order.
            static const int sites[9] = {-1, 0, -1, 1, 2, 3, -1, 4, -1};
            int site = sites[k];
            if (site >= 0) {
                [unroll] for (int j = 0; j < 4; j++)
                    guide += weights[spatial+(site*C+s)*4+j]*z[j];
            }
#endif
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
#ifdef PROJECT
        anchor[d] = a[d] = shifted(a[d], threshold, weights[slope+d]);
#else
        float4 z = a[d]+threshold;
        anchor[d] = a[d] = max(z,.1*z)-max(threshold,.1*threshold);
#endif
    }
#ifdef GUIDE
    guide = abs(guide);
#endif
    [unroll] for (int i = 0; i < 4; i++) {
        float4 m[C];
        [unroll] for (int t = 0; t < C; t++) m[t] = 0;
        [unroll] for (int j = 0; j < WIDTH; j++) {
            [unroll] for (int t = 0; t < C; t++)
                m[t] += weights[first+((i%2)*WIDTH+j)*C+t]*a[j/4][j%4];
        }
        [unroll] for (int t = 0; t < C; t++) {
#ifdef GUIDE
            if (i < 2)
                [unroll] for (int j = 0; j < 4; j++)
                    m[t] += weights[router+(i*4+j)*C+t]*guide[j];
#endif
            if (i >= 2) m[t] += anchor[t]*weights[gain+(i-2)*C+t];
            float4 threshold = weights[bias+(i+1)*C+t];
#ifdef PROJECT
            a[t] = shifted(m[t], threshold, weights[slope+(i+1)*C+t]);
#else
            float4 z = m[t]+threshold;
            a[t] = max(z,.1*z)-max(threshold,.1*threshold);
#endif
        }
    }
    [unroll] for (int j = 0; j < WIDTH; j++)
        y += weights[head+j]*a[j/4][j%4];
#ifdef GUIDE
    [unroll] for (int j = 0; j < 4; j++) y += weights[detail+j]*guide[j];
#endif
#endif
    float3 gainRGB = colorGain(moment);
    [unroll] for (int i = 0; i < 4; i++) {
        float3 delta = y[i]*gainRGB + float3(r[i],g[i],b[i]);
        correction[pos*2 + int2(i%2,i/2)] = float4((delta*511+512)/1023,0);
    }
}
#endif
