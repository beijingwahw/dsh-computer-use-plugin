export function normalizedToPixel(x, y, size) {
    return {
        x: Math.max(0, Math.min(Math.round(x * size.width), size.width - 1)),
        y: Math.max(0, Math.min(Math.round(y * size.height), size.height - 1)),
    };
}
