// 2x box reconstruction. See export_latest.py for the float4 layout.
Texture2D<float4> image : register(t0);
Texture2DArray<float4> source : register(t1);
RWTexture2DArray<float4> state : register(u0);
RWTexture2D<float4> outputImage : register(u1);
cbuffer Kernel : register(b0) { float4 weights[COUNT]; };
cbuffer Tiles : register(b1) { uint4 tiles[4096]; };

// Each band, including both halos, occupies at most 512 rows.
int3 slot(int2 p, int slice) { return int3(p.x, p.y & 511, slice); }

float4 activate(float4 x) { return max(x, x * .1); }

#ifdef FINISH
// 16x15x3x3 encoder, shared 16x16 transform, 12x16 head, biases and gain.
float4 shifted(float4 x, uint i) {
    float4 b = weights[652 + i];
    return activate(x + b) - activate(b);
}
void update(float4 x[4], out float4 y[4]) {
    [unroll] for (int i = 0; i < 4; ++i) {
        y[i] = 0;
        [unroll] for (int j = 0; j < 16; ++j)
            y[i] += x[j/4][j%4] * weights[540 + 4*j + i];
    }
}
#endif

[numthreads(16,8,1)]
void main(uint3 id : SV_DispatchThreadID) {
    uint4 tile = tiles[id.z];
    if (any(id.xy >= (tile.zw & 65535))) return;
    int2 p = tile.xy + id.xy;
    uint w,h;
    image.GetDimensions(w,h);
    int2 hi = int2(w,h)-1;
#ifdef FINISH
    float4 first[4], a[4], b[4];
    [unroll] for (int f = 0; f < 4; ++f) first[f] = 0;
    [loop] for (int t = 0; t < 9; ++t) {
        int2 q = clamp(p + int2(t%3,t/3)-1, 0, hi);
        float3 rgb = image[q].rgb;
        [unroll] for (int k = 0; k < 4; ++k)
            [unroll] for (int j = 0; j < 3; ++j)
                first[k] += rgb[j]*weights[60*t+4*j+k];
        [unroll] for (int i = 0; i < 3; ++i) {
            float4 v = source[slot(q,i)];
            [unroll] for (int l = 0; l < 4; ++l)
                [unroll] for (int m = 0; m < 4; ++m)
                    first[l] += v[m]*weights[60*t+12+i*16+4*m+l];
        }
    }
    [unroll] for (int i = 0; i < 4; ++i) first[i] = shifted(first[i],i);
    update(first,a);
    [unroll] for (int n = 0; n < 4; ++n) a[n] = shifted(a[n],4+n);
    update(a,b);
    [unroll] for (int r = 0; r < 4; ++r) b[r] = shifted(b[r]+first[r],8+r);
    float4 detail[3];
    [unroll] for (int c = 0; c < 3; ++c) {
        detail[c] = source[slot(p,c)]*weights[664+c];
        [unroll] for (int j = 0; j < 16; ++j)
            detail[c] += b[j/4][j%4]*weights[604+3*j+c];
    }
    float3 center = image[p].rgb, v[4], sum = 0;
    [unroll] for (int k = 0; k < 4; ++k) {
        int2 q = clamp(p + int2(k%2,k/2)*2-1,0,hi);
        v[k] = (9*center + 3*(image[int2(q.x,p.y)].rgb+image[int2(p.x,q.y)].rgb)
                + image[q].rgb)/16 + float3(detail[0][k],detail[1][k],detail[2][k]);
        sum += v[k];
    }
    [unroll] for (int l = 0; l < 4; ++l)
        outputImage[2*p+int2(l%2,l/2)] = float4(saturate(v[l]+center-.25*sum),1);
#else
    float4 z[OUTS];
    [unroll] for (int i = 0; i < OUTS; ++i) z[i] = weights[COUNT-OUTS+i];
    [loop] for (int t = 0; t < 9; ++t) {
        int2 q = clamp(p + int2(t%3,t/3)-1, 0, hi);
#ifdef FIRST
        float3 v = image[q].rgb;
        [unroll] for (int j = 0; j < 3; ++j)
            [unroll] for (int k = 0; k < OUTS; ++k)
                z[k] += v[j]*weights[(3*t+j)*OUTS+k];
#else
        [unroll] for (int j = 0; j < 8; ++j) {
            float4 v = source[slot(q,j)];
            [unroll] for (int m = 0; m < 4; ++m)
                [unroll] for (int k = 0; k < OUTS; ++k)
                    z[k] += v[m]*weights[(32*t+4*j+m)*OUTS+k];
        }
#endif
    }
    [unroll] for (int l = 0; l < OUTS; ++l) {
#ifdef BODY
        z[l] = source[slot(p,l)] + .1*z[l];
#endif
#if defined(BODY) || defined(FIRST)
        z[l] = activate(z[l]);
#endif
        state[slot(p,l)] = z[l];
    }
#endif
}
