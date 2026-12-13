// Narrow types around the Google Picker API, loaded only on a user gesture.
interface DocsView {
  setIncludeFolders(enabled: boolean): DocsView;
  setSelectFolderEnabled(enabled: boolean): DocsView;
  setOwnedByMe(owned: boolean): DocsView;
  setLabel(label: string): DocsView;
}
interface Result {
  action: string;
  docs?: { id?: string; mimeType?: string }[];
}
interface Picker {
  setVisible(show: boolean): void;
  dispose(): void;
}
interface Builder {
  addView(view: DocsView): Builder;
  setAppId(id: string): Builder;
  setOAuthToken(token: string): Builder;
  setDeveloperKey(key: string): Builder;
  setTitle(title: string): Builder;
  setOrigin(origin: string): Builder;
  setCallback(cb: (result: Result) => void): Builder;
  build(): Picker;
}
interface PickerApi {
  DocsView: new (id: string) => DocsView;
  ViewId: { FOLDERS: string };
  PickerBuilder: new () => Builder;
}
const host = globalThis as typeof globalThis & {
  google?: { picker?: PickerApi };
  gapi?: {
    load(name: string, config: { callback(): void; onerror(): void }): void;
  };
};
let loading: Promise<PickerApi> | undefined;
export function loadGooglePicker(): Promise<PickerApi> {
  const api = host.google?.picker;
  if (api?.PickerBuilder) return Promise.resolve(api);
  return (loading ??= new Promise<PickerApi>((resolve, reject) => {
    const fail = () => {
      window.clearTimeout(timer);
      reject(
        Error(
          "Google Picker failed to load. Check your network or paste the folder link.",
        ),
      );
    };
    const timer = window.setTimeout(fail, 15000);
    const load = () => {
      if (!host.gapi?.load) return fail();
      host.gapi.load("picker", {
        callback() {
          window.clearTimeout(timer);
          if (host.google?.picker?.PickerBuilder) resolve(host.google.picker);
          else fail();
        },
        onerror: fail,
      });
    };
    if (host.gapi?.load) return load();
    const script = document.createElement("script");
    script.src = "https://apis.google.com/js/api.js";
    script.async = true;
    script.onload = load;
    script.onerror = fail;
    document.head.append(script);
  }).finally(() => {
    loading = undefined;
  }));
}

export async function pickGoogleFolder(options: {
  key: string;
  appId: string;
  token: string;
  signal?: AbortSignal;
}): Promise<string | null> {
  const { key, appId, token, signal } = options;
  if (!key || !/^\d+$/.test(appId))
    throw Error(
      "Google Picker needs a browser key and numeric Cloud project number.",
    );
  const api = await loadGooglePicker();
  if (signal?.aborted) return null;
  return new Promise((resolve, reject) => {
    let picker: Picker | undefined;
    const cancel = () => finish(null);
    function finish(value: string | null, error?: unknown) {
      signal?.removeEventListener("abort", cancel);
      try {
        picker?.dispose();
      } finally {
        if (error) reject(error);
        else resolve(value);
      }
    }
    const folders = () =>
      new api.DocsView(api.ViewId.FOLDERS)
        .setIncludeFolders(true)
        .setSelectFolderEnabled(true);
    try {
      picker = new api.PickerBuilder()
        .setTitle("Select an AppSync backup folder")
        .addView(folders().setOwnedByMe(false).setLabel("Shared with me"))
        .addView(folders().setOwnedByMe(true).setLabel("My folders"))
        .setAppId(appId)
        .setOAuthToken(token)
        .setDeveloperKey(key)
        .setOrigin(window.location.origin)
        .setCallback((result) => {
          if (result.action === "cancel") return cancel();
          if (result.action === "error")
            return finish(
              null,
              Error(
                "Google Picker could not open. Check the browser key and project.",
              ),
            );
          if (result.action !== "picked") return;
          const doc = result.docs?.[0];
          if (
            !doc?.id ||
            !/^[\w-]+$/.test(doc.id) ||
            (doc.mimeType &&
              doc.mimeType !== "application/vnd.google-apps.folder")
          )
            return finish(null, Error("Select a Drive folder."));
          finish(doc.id);
        })
        .build();
      signal?.addEventListener("abort", cancel, { once: true });
      picker.setVisible(true);
    } catch (error) {
      finish(null, error);
    }
  });
}
