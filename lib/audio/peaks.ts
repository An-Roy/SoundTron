/**
 * Downsamples a decoded AudioBuffer into per-channel peak arrays for wavesurfer.
 * Each bucket stores the sample with the largest magnitude (sign preserved),
 * so wavesurfer renders the same shape it would after decoding itself.
 */
export function computePeaks(buffer: AudioBuffer, maxPoints = 8000, maxChannels = 2): Float32Array[] {
  const channels = Math.min(buffer.numberOfChannels, maxChannels);
  const points = Math.max(1, Math.min(maxPoints, buffer.length));
  const bucketSize = buffer.length / points;
  const result: Float32Array[] = [];

  for (let c = 0; c < channels; c++) {
    const data = buffer.getChannelData(c);
    const peaks = new Float32Array(points);
    for (let p = 0; p < points; p++) {
      const start = Math.floor(p * bucketSize);
      const end = Math.min(data.length, Math.max(start + 1, Math.floor((p + 1) * bucketSize)));
      let peak = 0;
      for (let i = start; i < end; i++) {
        const v = data[i];
        if (Math.abs(v) > Math.abs(peak)) peak = v;
      }
      peaks[p] = peak;
    }
    result.push(peaks);
  }
  return result;
}
