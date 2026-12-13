import { createBroker } from "../_shared/broker.mjs";
import { supabaseStorage } from "../_shared/supabase-store.mjs";
const env = (key: string) => Deno.env.get(key) ?? "";
const handler = createBroker({
  origin: env("DRIVE_ORIGIN"),
  redirectUri: env("DRIVE_REDIRECT_URI") || undefined,
  clientId: env("GOOGLE_CLIENT_ID"),
  secret: env("GOOGLE_CLIENT_SECRET"),
  key: env("DRIVE_KEY"),
  allowed: env("DRIVE_SCOPES") || "file",
  ...supabaseStorage(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY")),
});
Deno.serve(handler);
