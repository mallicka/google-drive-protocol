import {
  processJob,
  buffers,
  type Packed,
  type Hashes,
  type Job,
} from "./archive.js";
import type { SyncPayload } from "./types.js";
declare const WORKER_SOURCE: string;
export function run(
  job: { pack: SyncPayload<unknown>; deduplicate?: boolean },
  worker?: boolean,
  transfer?: boolean,
): Promise<Packed>;
export function run(
  job: { unpack: Uint8Array; checksum: string; expected?: Hashes },
  worker?: boolean,
): Promise<SyncPayload<unknown>>;
export function run(
  job: { hashFiles: Record<string, Uint8Array> },
  worker?: boolean,
): Promise<Hashes>;
export function run(
  job: Job,
  worker = true,
  transfer = false,
): Promise<unknown> {
  return execute(job, worker, transfer);
}
async function execute(
  job: Job,
  worker = true,
  transfer = false,
  signal?: AbortSignal,
): Promise<unknown> {
  if (!worker || typeof Worker === "undefined") return processJob(job);
  const url = URL.createObjectURL(
    new Blob([WORKER_SOURCE], { type: "text/javascript" }),
  );
  let thread: Worker | undefined;
  let abort: (() => void) | undefined;
  try {
    const w = (thread = new Worker(url));
    return await new Promise((resolve, reject) => {
      abort = () =>
        reject(new DOMException("Archive task cancelled", "AbortError"));
      signal?.addEventListener("abort", abort, { once: true });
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
      w.postMessage(
        job,
        transfer && "pack" in job ? buffers(job.pack.files) : [],
      );
    });
  } finally {
    if (abort) signal?.removeEventListener("abort", abort);
    thread?.terminate();
    URL.revokeObjectURL(url);
  }
}

/** Standalone utilities for portable, inline ZIPs. Each call releases its own worker. */
export class ArchiveWorkerClient {
  private controller = new AbortController();
  hashFiles(hashFiles: Record<string, Uint8Array>) {
    return execute(
      { hashFiles },
      true,
      false,
      this.controller.signal,
    ) as Promise<Hashes>;
  }
  pack(dataJson: string, inlineFiles?: Record<string, Uint8Array>) {
    return execute(
      { dataJson, inlineFiles },
      true,
      false,
      this.controller.signal,
    ) as Promise<{ zipBytes: Uint8Array; zipChecksum: string }>;
  }
  unpack(zipBytes: Uint8Array, zipChecksum?: string) {
    return execute(
      { zipBytes, zipChecksum },
      true,
      false,
      this.controller.signal,
    ) as Promise<{
      dataJson: string;
      files: Record<string, Uint8Array>;
      keys?: Record<string, unknown[]>;
    }>;
  }
  terminate() {
    this.controller.abort();
    this.controller = new AbortController();
  }
}
