// The sender posts one immutable file slice at a time. Transfer the resulting buffer back.
const deflate = async bytes => {
  const stream = new ReadableStream({ start(c) { c.enqueue(bytes); c.close(); } });
  return new Uint8Array(await new Response(stream.pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
};

self.onmessage = async ({ data: { part, probe } }) => {
  try {
    const raw = new Uint8Array(await part.arrayBuffer());
    if (raw.length !== part.size) throw new Error('Incomplete file read');
    const sample = raw.subarray(0, probe);
    let data = raw;
    if ((await deflate(sample)).length <= sample.length * 0.9) {
      const packed = await deflate(raw);
      if (packed.length < raw.length * 0.9) data = packed;
    }
    self.postMessage(data, [data.buffer]);
  } catch {
    self.postMessage(null); // the page will retry this slice locally
  }
};
self.postMessage('ready');
