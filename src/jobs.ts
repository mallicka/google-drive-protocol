import { processJob, type Job } from "./archive.js";
import type { SyncPayload } from "./types.js";
declare const WORKER_SOURCE: string;
export function run(
  job: { pack: SyncPayload<unknown> },
  worker?: boolean,
): Promise<{ bytes: Uint8Array; checksum: string }>;
export function run(
  job: { unpack: Uint8Array; checksum: string },
  worker?: boolean,
): Promise<SyncPayload<unknown>>;
export async function run(job: Job, worker = true): Promise<unknown> {
  if (!worker || typeof Worker === "undefined") return processJob(job);
  const url = URL.createObjectURL(
    new Blob([WORKER_SOURCE], { type: "text/javascript" }),
  );
  let thread: Worker | undefined;
  try {
    const w = (thread = new Worker(url));
    return await new Promise((resolve, reject) => {
      w.onmessage = ({ data }) =>
        data.error ? reject(new Error(data.error)) : resolve(data.result);
      w.onerror = (e) =>
        reject(
          new Error(
            e.message ||
              "Snapshot worker blocked. Allow worker-src blob: or set useWorker to false.",
          ),
        );
      w.onmessageerror = () => reject(new Error("Worker message failed"));
      w.postMessage(job);
    });
  } finally {
    thread?.terminate();
    URL.revokeObjectURL(url);
  }
}
