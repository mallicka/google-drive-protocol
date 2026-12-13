import { processJob, buffers, type Packed } from "./archive.js";
self.onmessage = async ({ data }) => {
  try {
    const result = await processJob(data);
    const transfers =
      "hashFiles" in data ? [] : buffers((result as Packed).files);
    if ("dataJson" in data)
      transfers.push(
        (result as { zipBytes: Uint8Array }).zipBytes.buffer as ArrayBuffer,
      );
    if ("pack" in data)
      transfers.push((result as Packed).bytes.buffer as ArrayBuffer);
    self.postMessage({ result }, { transfer: transfers });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
