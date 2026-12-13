import {
  AuthRequiredError,
  DRIVE_FILE_SCOPE,
  DRIVE_READ_SCOPE,
  DRIVE_WRITE_SCOPE,
} from "./auth.js";
export type GrantMode = "file" | "read" | "write";
export interface DriveSession {
  clientId: string;
  token(
    scope: string,
    interactive: boolean,
    expectedAccount?: string,
    rejectedExpiry?: number,
  ): Promise<{ accessToken: string; expiresAt: number; accountId: string }>;
  validate?(): Promise<void>;
  disconnect(revoke?: boolean): Promise<void>;
}
interface BrokerOptions {
  clientId: string;
  endpoint?: string;
}
export function createBrokerAuth({
  clientId,
  endpoint = "/drive-auth",
}: BrokerOptions): DriveSession {
  const url = new URL(endpoint, location.origin);
  if (url.origin !== location.origin)
    throw Error("Proxy the broker on the app's origin.");
  return brokerClient(clientId, url.href);
}
export function brokerClient(
  clientId: string,
  endpoint: string,
  headers?: (interactive: boolean) => Promise<Record<string, string>>,
): DriveSession {
  if (!clientId) throw Error("Google client ID required");
  const request = async (
    action: string,
    scope: GrantMode,
    params: Record<string, string | undefined> = {},
    interactive = false,
  ) => {
    const res = await fetch(endpoint, {
      method: "POST",
      credentials: headers ? "omit" : "same-origin",
      cache: "no-store",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        "X-Drive-Sync": "1",
        ...(await headers?.(interactive)),
      },
      body: JSON.stringify({ action, clientId, scope, ...params }),
    });
    if (res.status === 401) throw new AuthRequiredError();
    const body = await res.json().catch(() => null);
    if (!res.ok || !body)
      throw Error(
        body?.error ||
          "Drive broker unavailable. Check the endpoint and origin.",
      );
    return body;
  };
  let bound: string | undefined;
  return {
    clientId,
    async token(scope, interactive, expectedAccount, rejectedExpiry) {
      const mode =
        scope === DRIVE_FILE_SCOPE
          ? "file"
          : scope === DRIVE_READ_SCOPE
            ? "read"
            : scope === DRIVE_WRITE_SCOPE
              ? "write"
              : null;
      if (!mode) throw Error("Unknown scope.");
      const accountId = expectedAccount ?? bound;
      // Reserve the popup in the click handler, before asynchronous session checks.
      const popup = interactive
        ? window.open("about:blank", "_blank", "popup,width=520,height=690")
        : null;
      try {
        let value;
        try {
          value = await request("token", mode, {
            accountId,
            rejectedExpiry: rejectedExpiry?.toString(),
          });
        } catch (e) {
          if (!(e instanceof AuthRequiredError) || !interactive) throw e;
          if (!popup) throw Error("Allow popups to connect Google Drive.");
          const { url, state } = await request(
            "start",
            mode,
            { accountId },
            true,
          );
          if (
            new URL(url).origin !== "https://accounts.google.com" ||
            !/^[\w-]{43}$/.test(state)
          )
            throw Error("Unexpected Google authorization response.");
          const code = await waitForCode(popup, url, state);
          await request("exchange", mode, { state, code });
          value = await request("token", mode, { accountId });
        }
        if (
          !value.accessToken ||
          !(value.expiresAt > Date.now()) ||
          !value.accountId ||
          (accountId && value.accountId !== accountId)
        )
          throw Error("Invalid Drive session. Reconnect.");
        bound = value.accountId;
        return value;
      } finally {
        popup?.close();
      }
    },
    async disconnect(revoke = false) {
      try {
        await request(revoke ? "revoke" : "disconnect", "file");
      } catch (e) {
        if (!(e instanceof AuthRequiredError)) throw e;
      } finally {
        bound = undefined;
      }
    },
  };
}
function waitForCode(popup: Window, url: string, state: string) {
  return new Promise<string>((resolve, reject) => {
    const channel = new BroadcastChannel("drive-sync-" + state);
    let closedAt = 0;
    const deadline = Date.now() + 600000;
    const stop = () => {
      clearInterval(timer);
      channel.close();
    };
    const timer = setInterval(() => {
      if (popup.closed && !closedAt) closedAt = Date.now();
      if (Date.now() > deadline || (closedAt && Date.now() - closedAt > 1200)) {
        stop();
        reject(Error("Google sign-in cancelled or timed out."));
      }
    }, 400);
    channel.onmessage = ({ data }) => {
      if (data?.state !== state) return;
      stop();
      if (data.error || !data.code)
        reject(Error("Google access was not granted."));
      else resolve(data.code);
    };
    try {
      popup.location.href = url;
    } catch (e) {
      stop();
      reject(e);
    }
  });
}
