import { processJob } from "./archive.js";
self.onmessage = async ({ data }) => {
  try {
    self.postMessage({ result: await processJob(data) });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
