// Sort within each 32x16 tile. Read the global mask across tile borders.
// Dense pixels use all nine neighbors. Their one-pixel halo needs only
// pointwise updates, so no pass reads stale features beyond that halo.
Texture2D<uint> active : register(t9);
RWTexture2D<uint> coords : register(u0);
groupshared uint counts[2];
groupshared uint slots[512];

[numthreads(512, 1, 1)]
void main(uint3 group : SV_GroupID, uint id : SV_GroupIndex) {
    uint2 origin = group.xy * uint2(32, 16);
    uint2 p = origin + uint2(id % 32, id / 32);
    if (id < 2) counts[id] = 0;
    slots[id] = 0;
    GroupMemoryBarrierWithGroupSync();

    uint w, h;
    active.GetDimensions(w, h);
    if (all(p < uint2(w, h))) {
        bool core = active[p] != 0;
        uint edge = 0;
        [unroll] for (int y = -1; y <= 1; ++y)
        [unroll] for (int x = -1; x <= 1; ++x)
            edge |= active[int2(p) + int2(x, y)];
        if (edge != 0) {
            uint at;
            InterlockedAdd(counts[core ? 0 : 1], 1, at);
            uint val = p.x | (p.y << 16) | (core ? 0x80000000 : 0x40000000);
            slots[core ? at : 511-at] = val;
        }
    }
    GroupMemoryBarrierWithGroupSync();
    // Consecutive batches of 32 must occupy the 8x4 rectangles consumed by
    // Rmp8x8. Unused slots remain zero, including on partially covered tiles.
    uint2 q = uint2(((id >> 5) % 4)*8 + id%8, (id >> 7)*4 + ((id >> 3) % 4));
    coords[origin + q] = slots[id];
}
