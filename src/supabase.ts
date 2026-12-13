import { createClient } from "@supabase/supabase-js";
import { brokerClient, type DriveSession } from "./backend.js";
import { AuthRequiredError } from "./auth.js";
export interface SupabaseAuthOptions {
  projectId?: string;
  url?: string;
  publishableKey: string;
  clientId: string;
  client?: {
    auth: {
      getSession(): Promise<{
        data: {
          session: { access_token: string; user: { id: string } } | null;
        };
        error: unknown;
      }>;
      signInAnonymously(): Promise<{
        data: {
          session: { access_token: string; user: { id: string } } | null;
        };
        error: unknown;
      }>;
    };
  };
  anonymous?: boolean;
}
export function createSupabaseAuth({
  projectId,
  url,
  publishableKey,
  clientId,
  client,
  anonymous = false,
}: SupabaseAuthOptions): DriveSession {
  if (!url && (!projectId || !/^[a-z0-9-]+$/.test(projectId)))
    throw Error("Specify a Supabase project ID or URL.");
  const base = new URL(url ?? "https://" + projectId + ".supabase.co");
  if (
    base.protocol !== "https:" &&
    !["localhost", "127.0.0.1"].includes(base.hostname)
  )
    throw Error("Use an HTTPS Supabase URL.");
  if (!publishableKey || publishableKey.startsWith("sb_secret_"))
    throw Error("Use the Supabase publishable key.");
  if (
    publishableKey.startsWith("eyJ") &&
    JSON.parse(
      atob(
        publishableKey.split(".")[1].replaceAll("-", "+").replaceAll("_", "/"),
      ),
    ).role !== "anon"
  )
    throw Error("Do not use a service role key.");
  const sb =
    client ??
    createClient(base.origin, publishableKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
        storageKey: "__drive_sync__:supabase:" + base.host,
      },
    });
  let userId: string | undefined;
  const headers = async (interactive: boolean) => {
    const result = await sb.auth.getSession();
    if (result.error) throw result.error;
    let session = result.data.session;
    if (userId && userId !== session?.user.id) throw new AuthRequiredError();
    if (!session && interactive && anonymous) {
      const auth = await sb.auth.signInAnonymously();
      if (auth.error) throw auth.error;
      session = auth.data.session;
    }
    if (!session) {
      if (interactive)
        throw Error("Sign in to Supabase before connecting Drive.");
      throw new AuthRequiredError();
    }
    userId = session.user.id;
    return {
      authorization: "Bearer " + session.access_token,
      apikey: publishableKey,
    };
  };
  const provider = brokerClient(
    clientId,
    base.origin + "/functions/v1/drive-broker",
    headers,
  );
  return {
    ...provider,
    async validate() {
      await headers(false);
    },
    async disconnect(revoke) {
      try {
        await provider.disconnect(revoke);
      } finally {
        userId = undefined;
      }
    },
  };
}
