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
  private refreshing?: Promise<string>;
  private rejectedExpiry?: number;
  unauthorized() {
    this.rejectedExpiry = this.expires;
    this.invalidate();
  }
  private token = "";
  private expires = 0;
  private generation = 0;
  constructor(
    private clientId: string,
    private scope = DRIVE_FILE_SCOPE,
    private email?: string,
    private session?: import("./backend.js").DriveSession,
    private expectedAccount?: string,
  ) {}
  isAuthenticated() {
    return (
      !!this.token && (!!this.session || Date.now() < this.expires - 60000)
    );
  }
  async getToken(interactive = true, resume = false): Promise<string> {
    if (this.token && Date.now() < this.expires - 60000) {
      const generation = this.generation;
      if (this.session?.validate) {
        try {
          await this.session.validate();
        } catch {
          this.invalidate();
          throw new AuthRequiredError();
        }
        if (this.generation !== generation) throw new AuthRequiredError();
      }
      return this.token;
    }
    if (this.session) {
      if (this.refreshing) return this.refreshing;
      const generation = this.generation;
      this.refreshing = this.session
        .token(
          this.scope,
          interactive,
          this.expectedAccount,
          this.rejectedExpiry,
        )
        .then((value) => {
          if (generation !== this.generation) throw new AuthRequiredError();
          this.rejectedExpiry = undefined;
          this.expires = value.expiresAt;
          this.expectedAccount = value.accountId;
          return (this.token = value.accessToken);
        })
        .catch((e) => {
          if (e?.name === "AuthRequiredError") {
            this.invalidate();
            throw new AuthRequiredError();
          }
          throw e;
        })
        .finally(() => {
          this.refreshing = undefined;
        });
      return this.refreshing;
    }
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
          prompt: resume
            ? ""
            : this.scope === DRIVE_FILE_SCOPE
              ? "select_account"
              : "consent",
        });
    });
  }
  invalidate() {
    this.generation++;
    this.token = "";
    this.expires = 0;
  }
  signOut(revoke = false) {
    this.expectedAccount = undefined;
    this.rejectedExpiry = undefined;
    const token = this.token;
    this.invalidate();
    if (revoke && token) oauth()?.revoke(token, () => {});
  }
}
