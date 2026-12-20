// Each adapter has its own frame cursor. Tests provide the image lazily.
export function frameSequence(readImage: () => string) {
  return function fingerprintAdapter(screenSeq: string[], regionSeq: string[]) {
    let n = -1;
    const at = (seq: string[]): string => seq[Math.min(Math.max(n, 0), seq.length - 1)];
    return {
      takeScreenshot: async (args?: { wantRegionHash?: unknown; metaOnly?: boolean }) => {
        n++;
        const image = readImage();
        void args;
        return {
          ok: true as const,
          value: {
            transport: 'base64' as const, name: '', size: Buffer.from(image, 'base64').length, shape: [1, 1, 3] as [number, number, number],
            dtype: 'uint8', stride: 0, format: 'png', width: 1, height: 1, captured_at: 1,
            image_base64: image, dhash: at(screenSeq), phash: null, region_dhash: at(regionSeq),
            unchanged: false, frame_id: null,
          },
        };
      },
    };
  };
}
