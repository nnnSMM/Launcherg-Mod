// Classification is based on the original image, never on a previous frame.
// Sample the immediate cross so that 1px stripes are not mistaken for flat colors.
Texture2D<float4> image : register(t8);
RWTexture2D<uint> active : register(u0);

[numthreads(8, 8, 1)]
void main(uint3 xy : SV_DispatchThreadID) {
    int2 p = int2(xy.xy);
    uint w, h;
    image.GetDimensions(w, h);
    if (any(p >= int2(w, h))) return;
    const float3 weights = float3(.299, .587, .114);
    float3 lo = image[p].rgb, hi = lo;
    float ymin = dot(lo, weights), ymax = ymin;
    [unroll] for (int i = 0; i < 4; ++i) {
        int2 a = int2(i % 2, i / 2);
        int2 d = a * 2 - 1;
        int2 axis = int2(a.x, 1-a.x) * d.y;
        float3 x = image[clamp(p + axis, 0, int2(w-1, h-1))].rgb;
        float3 y = image[clamp(p + d*2, 0, int2(w-1, h-1))].rgb;
        float l1 = dot(x, weights), l2 = dot(y, weights);
        ymin = min(ymin, min(l1, l2));
        ymax = max(ymax, max(l1, l2));
        lo = min(lo, min(x, y));
        hi = max(hi, max(x, y));
    }
    float3 span = hi - lo;
    float rgb = max(max(span.x, span.y), span.z);
    active[p] = max(rgb * 0.6, ymax - ymin) * 255.0 >= 9.5;
}
