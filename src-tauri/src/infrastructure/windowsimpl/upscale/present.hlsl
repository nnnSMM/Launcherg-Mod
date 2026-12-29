struct Vertex {
    float4 pos : SV_Position;
    float2 uv : TEXCOORD;
};

Vertex fullscreen(uint id : SV_VertexID) {
    Vertex v;
    v.uv = float2((id << 1) & 2, id & 2);
    v.pos = float4(v.uv * float2(2, -2) + float2(-1, 1), 0, 1);
    return v;
}

Texture2D<float4> image : register(t0);
Texture2D<float4> correction : register(t1);
SamplerState linearClamp : register(s0);

float4 display(Vertex v) : SV_Target {
    float3 rgb = image.SampleLevel(linearClamp, v.uv, 0).rgb;
    return float4(saturate(rgb + correction.SampleLevel(linearClamp, v.uv, 0).xxx), 1);
}

float4 displayRGB(Vertex v) : SV_Target {
    float3 rgb = image.SampleLevel(linearClamp, v.uv, 0).rgb;
    return float4(saturate(rgb + correction.SampleLevel(linearClamp, v.uv, 0).rgb), 1);
}

float4 displayPacked(Vertex v) : SV_Target {
    float3 rgb = image.SampleLevel(linearClamp, v.uv, 0).rgb;
    float3 packed = correction.SampleLevel(linearClamp, v.uv, 0).rgb;
    return float4(saturate(rgb + (packed*1023 - 512)/511), 1);
}
