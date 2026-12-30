// Regress each colour difference (R-Y, G-Y, B-Y) on the luma difference.
// The four axial neighbours already participate in the RGB skip filter.
float4 colorMoment(float3 difference) {
    float dy = dot(difference, float3(.299, .587, .114));
    return float4(difference - dy, dy) * dy;
}

float3 colorGain(float4 moment) {
    // Fade to neutral on flat patches. Bound the response on isoluminant edges.
    return 1 + clamp(moment.rgb / (moment.w + .01), -1, 1);
}
