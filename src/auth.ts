export const DRIVE_FILE_SCOPE = "https://www.googleapis.com/auth/drive.file";
export const DRIVE_READ_SCOPE =
  "https://www.googleapis.com/auth/drive.readonly";
export const DRIVE_WRITE_SCOPE = "https://www.googleapis.com/auth/drive";
interface GoogleOAuth {
  initTokenClient(config: {
    client_id: string;
    scope: string;
    include_granted_scopes: boolean;
    login_hint?: string;
    callback: (result: {
      access_token?: string;
      expires_in?: number;
      error?: string;
      scope?: string;
    }) => void;
    error_callback: (e: { type: string }) => void;
  }): { requestAccessToken(options: { prompt: string }): void };
  revoke(token: string, done: () => void): void;
}
const oauth = () =>
  (
    globalThis as typeof globalThis & {
      google?: { accounts?: { oauth2?: GoogleOAuth } };
    }
  ).google?.accounts?.oauth2;
let loading: Promise<void> | undefined;
export async function loadGoogleIdentity() {
  if (oauth()) return;
  loading ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.onload = () =>
      oauth()
        ? resolve()
        : reject(new Error("Google Identity Services unavailable"));
    script.onerror = () =>
      reject(new Error("Failed to load Google Identity Services"));
    document.head.append(script);
  }).finally(() => {
    loading = undefined;
  });
  return loading;
}
export class AuthRequiredError extends Error {
  constructor() {
    super("Connect Google Drive to continue.");
    this.name = "AuthRequiredError";
  }
}
export class GoogleBrowserAuth {
  private token = "";
  private expires = 0;
  private generation = 0;
  constructor(
    private clientId: string,
    private scope = DRIVE_FILE_SCOPE,
    private email?: string,
  ) {}
  isAuthenticated() {
    return !!this.token && Date.now() < this.expires - 60000;
  }
  async getToken(interactive = true): Promise<string> {
    if (this.isAuthenticated()) return this.token;
    if (!interactive) throw new AuthRequiredError();
    if (!this.clientId.trim())
      throw new Error("A Google Web client ID is required");
    const generation = ++this.generation;
    await loadGoogleIdentity();
    return new Promise((resolve, reject) => {
      if (generation !== this.generation)
        return reject(new AuthRequiredError());
      oauth()!
        .initTokenClient({
          client_id: this.clientId,
          scope: this.scope,
          login_hint: this.email,
          include_granted_scopes: false,
          callback: (r) => {
            if (
              generation !== this.generation ||
              r.error ||
              !r.access_token ||
              (r.scope && !r.scope.split(" ").includes(this.scope))
            )
              return reject(new Error(r.error || "Drive authorization failed"));
            this.expires = Date.now() + Number(r.expires_in ?? 3600) * 1000;
            this.token = r.access_token;
            resolve(this.token);
          },
          error_callback: (e) =>
            reject(new Error("Google sign-in failed: " + e.type)),
        })
        .requestAccessToken({
          prompt:
            this.scope === DRIVE_FILE_SCOPE ? "select_account" : "consent",
        });
    });
  }
  invalidate() {
    this.generation++;
    this.token = "";
    this.expires = 0;
  }
  signOut(revoke = false) {
    const token = this.token;
    this.invalidate();
    if (revoke && token) oauth()?.revoke(token, () => {});
  }
}
