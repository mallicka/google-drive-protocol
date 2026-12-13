"use client";
import { createElement, useRef, useEffect } from "react";
import {
  defineDriveSync,
  type DriveSyncElement,
  type DriveSyncEngine,
} from "./index.js";
export interface DriveSyncModalProps<T> {
  isOpen: boolean;
  onClose: () => void;
  engine: DriveSyncEngine<T>;
  appName?: string;
  defaultClientId?: string;
  onSyncComplete?: () => void;
  onError?: (error: unknown) => void;
}
export function DriveSyncModal<T>(props: DriveSyncModalProps<T>) {
  const ref = useRef<DriveSyncElement>(null);
  useEffect(() => {
    const el = ref.current!;
    const fail = (e: Event) => props.onError?.((e as CustomEvent).detail);
    const completed = () => props.onSyncComplete?.();
    const close = () => props.onClose();
    el.addEventListener("sync-close", close);
    el.addEventListener("sync-complete", completed);
    el.addEventListener("sync-error", fail);
    return () => {
      el.removeEventListener("sync-close", close);
      el.removeEventListener("sync-complete", completed);
      el.removeEventListener("sync-error", fail);
    };
  }, [props.onClose, props.onSyncComplete, props.onError]);
  useEffect(() => {
    defineDriveSync();
    const el = ref.current!;
    el.engine = props.engine;
    if (props.isOpen) el.showModal();
    else el.close();
  }, [props.engine, props.isOpen]);
  return createElement("drive-sync", {
    ref,
    "no-trigger": "",
    "app-name": props.appName,
    "client-id": props.defaultClientId,
  });
}
