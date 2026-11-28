// Tiny helpers for turning microphone samples into a WAV file the server can read.
// Kept in its own file (no DOM access) so it can be unit-tested under Node.

/** Join an array of Float32Array chunks into one Float32Array. */
function concatFloat32(chunks) {
  let n = 0;
  for (const c of chunks) n += c.length;
  const out = new Float32Array(n);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

/** Float32 samples in [-1, 1] -> ArrayBuffer holding a 16-bit mono PCM WAV file at `sampleRate`. */
function encodeWav(samples, sampleRate) {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const str = (off, s) => { for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i)); };
  str(0, "RIFF"); v.setUint32(4, 36 + samples.length * 2, true); str(8, "WAVE");
  str(12, "fmt "); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);                  // PCM
  v.setUint16(22, 1, true);                  // mono
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);     // byte rate
  v.setUint16(32, 2, true);                  // block align
  v.setUint16(34, 16, true);                 // bits per sample
  str(36, "data"); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));          // clip
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return buf;
}
