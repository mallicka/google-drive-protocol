import { zipSync, unzipSync } from "fflate";
import { canonical, MAX_SIZE, sha256Hex } from "./archive.js";

const utf8 = new TextEncoder();
const random = (length: number) =>
  crypto.getRandomValues(new Uint8Array(length));
const context = "Drive Sync Protocol / encrypted backups / v3";
const invalid =
  "Unable to unlock this backup. Check your key, original folder and backup integrity.";
export class BackupEncryptionError extends Error {
  constructor(message = invalid) {
    super(message);
    this.name = "BackupEncryptionError";
  }
}

/** Import once. The engine applies a random salt when deriving the AES key. */
export async function passphraseKey(phrase: string): Promise<CryptoKey> {
  if (
    typeof phrase !== "string" ||
    phrase.trim().length < 12 ||
    /[\ud800-\udfff]/u.test(phrase)
  )
    throw new BackupEncryptionError(
      "Use a long, unique passphrase of at least 12 characters.",
    );
  const bytes = utf8.encode(phrase);
  try {
    return await crypto.subtle.importKey("raw", bytes, "PBKDF2", false, [
      "deriveKey",
    ]);
  } finally {
    bytes.fill(0);
  }
}

/** Local PRF operation only. No credential responses are sent to the broker. */
export async function passkeyKey(
  options: { create?: boolean; label?: string } = {},
): Promise<CryptoKey> {
  const unsupported = () =>
    new BackupEncryptionError(
      "A passkey with WebAuthn PRF support and user verification is required. Try the original passkey on a supported device.",
    );
  if (
    !globalThis.isSecureContext ||
    !globalThis.PublicKeyCredential ||
    !navigator.credentials
  )
    throw unsupported();
  let credentialId: ArrayBuffer | undefined;
  if (options.create) {
    const name = options.label || "Encrypted Drive backups";
    const created = (await navigator.credentials.create({
      publicKey: {
        challenge: random(32),
        rp: { name: "Drive Sync" },
        user: { id: random(32), name, displayName: name },
        authenticatorSelection: {
          residentKey: "required",
          userVerification: "required",
        },
        pubKeyCredParams: [
          { type: "public-key", alg: -7 },
          { type: "public-key", alg: -257 },
        ],
        extensions: { prf: {} } as AuthenticationExtensionsClientInputs,
      },
    })) as PublicKeyCredential | null;
    if (
      !created ||
      !(created.getClientExtensionResults() as { prf?: { enabled?: boolean } })
        .prf?.enabled
    )
      throw unsupported();
    credentialId = created.rawId;
  }
  const assertion = (await navigator.credentials.get({
    publicKey: {
      challenge: random(32),
      userVerification: "required",
      allowCredentials: credentialId
        ? [{ type: "public-key", id: credentialId }]
        : [],
      extensions: {
        prf: { eval: { first: utf8.encode(context) } },
      } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;
  if (!assertion) throw unsupported();
  const flags = new Uint8Array(
    (assertion.response as AuthenticatorAssertionResponse).authenticatorData,
  )[32];
  const output = (
    assertion.getClientExtensionResults() as {
      prf?: { results?: { first?: ArrayBuffer } };
    }
  ).prf?.results?.first;
  if (!(flags & 4) || output?.byteLength !== 32) throw unsupported();
  try {
    return await crypto.subtle.importKey("raw", output, "HKDF", false, [
      "deriveKey",
    ]);
  } finally {
    new Uint8Array(output).fill(0);
  }
}

function base64(bytes: Uint8Array) {
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += 32766)
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 32766))));
  return chunks.join("");
}
function decode(value: unknown) {
  if (typeof value !== "string") throw new BackupEncryptionError();
  const bytes = Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
  if (base64(bytes) !== value) throw new BackupEncryptionError();
  return bytes;
}
function kdf(key: CryptoKey) {
  if (
    typeof CryptoKey === "undefined" ||
    !(key instanceof CryptoKey) ||
    key.type !== "secret"
  )
    throw new BackupEncryptionError("Supply a Web Crypto backup key.");
  if (
    key.algorithm.name === "AES-GCM" &&
    (key.algorithm as AesKeyAlgorithm).length === 256 &&
    key.usages.includes("encrypt") &&
    key.usages.includes("decrypt")
  )
    return "AES-256-GCM";
  if (key.usages.includes("deriveKey")) {
    if (key.algorithm.name === "PBKDF2") return "PBKDF2-SHA256-600000";
    if (key.algorithm.name === "HKDF") return "HKDF-SHA256";
  }
  throw new BackupEncryptionError(
    "Use an AES-256-GCM key with encrypt and decrypt usage, passphraseKey or passkeyKey.",
  );
}
const v4 = "Drive Sync Protocol / encrypted backups / v4";
export type UnlockMethod = "passphrase" | "passkey" | "recovery" | "key";
export type BackupKey =
  CryptoKey | { readonly method: "recovery"; readonly key: CryptoKey };
export interface KeySettings {
  folderId: string;
  manifestHash: string;
  methods: UnlockMethod[];
  current: UnlockMethod;
  canManage: boolean;
  legacy: boolean;
}
interface Slot {
  method: UnlockMethod;
  salt: string;
  wrapped: string;
}
export interface Envelope {
  salt: string;
  slots?: Slot[];
}

function hex(bytes: Uint8Array) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
}
async function checksum(bytes: Uint8Array) {
  return (await sha256Hex(bytes)).slice(0, 8).toUpperCase();
}

/** Generates a bearer secret. Never log or persist it with the backup. */
export async function generateRecoveryCode(): Promise<string> {
  const bytes = random(32);
  try {
    return (
      "DSR1-" + (hex(bytes) + (await checksum(bytes))).match(/.{8}/g)!.join("-")
    );
  } finally {
    bytes.fill(0);
  }
}
export async function recoveryKey(code: string): Promise<BackupKey> {
  const normalized = code.toUpperCase().replace(/[\s-]/g, "");
  const bad = () =>
    new BackupEncryptionError("Invalid recovery code. Check all nine groups.");
  if (!/^DSR1[A-F0-9]{72}$/.test(normalized)) throw bad();
  const bytes = Uint8Array.from(normalized.slice(4, 68).match(/../g)!, (s) =>
    parseInt(s, 16),
  );
  try {
    if ((await checksum(bytes)) !== normalized.slice(68)) throw bad();
    return Object.freeze({
      method: "recovery" as const,
      key: await crypto.subtle.importKey("raw", bytes, "HKDF", false, [
        "deriveKey",
      ]),
    });
  } finally {
    bytes.fill(0);
  }
}
function material(input: BackupKey) {
  if (
    input &&
    typeof input === "object" &&
    "method" in input &&
    input.method === "recovery"
  ) {
    if (kdf(input.key) !== "HKDF-SHA256") throw new BackupEncryptionError();
    return { method: "recovery" as const, key: input.key };
  }
  const key = input as CryptoKey;
  const alg = kdf(key);
  const method: UnlockMethod =
    alg === "HKDF-SHA256"
      ? "passkey"
      : alg === "AES-256-GCM"
        ? "key"
        : "passphrase";
  return { method, key };
}

function saltBytes(salt: unknown) {
  if (typeof salt !== "string" || salt.length !== 24)
    throw new BackupEncryptionError();
  const bytes = decode(salt);
  if (bytes.length !== 16) throw new BackupEncryptionError();
  return bytes;
}
function validateSlots(input: unknown): Slot[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > 4)
    throw new BackupEncryptionError();
  const seen = new Set<string>();
  for (const slot of input) {
    if (
      !slot ||
      Object.keys(slot).length !== 3 ||
      !["passphrase", "passkey", "recovery", "key"].includes(slot.method) ||
      seen.has(slot.method) ||
      typeof slot.wrapped !== "string" ||
      slot.wrapped.length !== 80 ||
      decode(slot.wrapped).length !== 60
    )
      throw new BackupEncryptionError();
    saltBytes(slot.salt);
    seen.add(slot.method);
  }
  if (!input.some((slot) => slot.method !== "recovery"))
    throw new BackupEncryptionError();
  return input;
}
async function derive(raw: CryptoKey, salt: string, info: string) {
  const bytes = saltBytes(salt);
  if (raw.algorithm.name === "AES-GCM") return raw;
  return crypto.subtle.deriveKey(
    raw.algorithm.name === "PBKDF2"
      ? { name: "PBKDF2", hash: "SHA-256", iterations: 600000, salt: bytes }
      : { name: "HKDF", hash: "SHA-256", salt: bytes, info: utf8.encode(info) },
    raw,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}
async function seal(key: CryptoKey, aad: unknown, bytes: Uint8Array) {
  const iv = random(12);
  const body = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv,
      tagLength: 128,
      additionalData: utf8.encode(canonical(aad)),
    },
    key,
    bytes as Uint8Array<ArrayBuffer>,
  );
  const result = new Uint8Array(12 + body.byteLength);
  result.set(iv);
  result.set(new Uint8Array(body), 12);
  return result;
}
async function open(key: CryptoKey, aad: unknown, body: Uint8Array) {
  if (body.length < 28) throw new BackupEncryptionError();
  try {
    return new Uint8Array(
      await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: new Uint8Array(body.subarray(0, 12)),
          tagLength: 128,
          additionalData: utf8.encode(canonical(aad)),
        },
        key,
        body.subarray(12) as Uint8Array<ArrayBuffer>,
      ),
    );
  } catch {
    throw new BackupEncryptionError();
  }
}

export class BackupVault {
  #material: CryptoKey;
  readonly method: UnlockMethod;
  #cached?: { id: string; cipher: FolderCipher };
  constructor(
    input: BackupKey,
    private app: string,
  ) {
    const { key, method } = material(input);
    this.#material = key;
    this.method = method;
  }
  private async wrapping(folder: string, salt: string, slotSalt: string) {
    const aad = [v4, this.app, folder, salt, "wrap", this.method, slotSalt];
    return { aad, key: await derive(this.#material, slotSalt, canonical(aad)) };
  }
  private async wrap(folder: string, salt: string, secret: Uint8Array) {
    const slotSalt = base64(random(16));
    const { key, aad } = await this.wrapping(folder, salt, slotSalt);
    const wrapped = base64(await seal(key, aad, secret));
    return { method: this.method, salt: slotSalt, wrapped };
  }
  private async unwrap(folder: string, salt: string, slots: Slot[]) {
    const slot = slots.find((s) => s.method === this.method);
    if (!slot) throw new BackupEncryptionError();
    const { key, aad } = await this.wrapping(folder, salt, slot.salt);
    return open(key, aad, decode(slot.wrapped));
  }
  private async fromMaster(
    folder: string,
    salt: string,
    slots: Slot[],
    secret: Uint8Array,
  ) {
    if (secret.length !== 32) throw new BackupEncryptionError();
    const key = await crypto.subtle.importKey(
      "raw",
      secret as Uint8Array<ArrayBuffer>,
      "AES-GCM",
      false,
      ["encrypt", "decrypt"],
    );
    return new FolderCipher(key, this.app, folder, salt, "master", slots);
  }
  async folder(folder: string, envelope?: Envelope) {
    if (!envelope) {
      if (this.method === "recovery")
        throw new BackupEncryptionError(
          "Recovery codes can only open an existing backup.",
        );
      const salt = base64(random(16)),
        master = random(32);
      try {
        const slot = await this.wrap(folder, salt, master);
        return await this.fromMaster(folder, salt, [slot], master);
      } finally {
        master.fill(0);
      }
    }
    const { salt, slots } = envelope;
    const id = canonical([folder, salt, slots ?? null]);
    if (this.#cached?.id === id) return this.#cached.cipher;
    let cipher: FolderCipher;
    if (slots) {
      const master = await this.unwrap(folder, salt, slots);
      try {
        cipher = await this.fromMaster(folder, salt, slots, master);
      } finally {
        master.fill(0);
      }
    } else {
      if (this.method === "recovery") throw new BackupEncryptionError();
      const key = await derive(this.#material, salt, context);
      cipher = new FolderCipher(
        key,
        this.app,
        folder,
        salt,
        kdf(this.#material),
      );
    }
    this.#cached = { id, cipher };
    return cipher;
  }
  async change(
    folder: string,
    { salt, slots }: Envelope,
    change: { set: BackupKey } | { remove: UnlockMethod },
  ) {
    if (!slots)
      throw new BackupEncryptionError(
        "A 3.0 library needs a fresh encrypted backup to enable recovery.",
      );
    const replacement =
      "set" in change ? new BackupVault(change.set, this.app) : undefined;
    const method = "remove" in change ? change.remove : replacement!.method;
    const next = slots.filter((s) => s.method !== method);
    if (
      !replacement &&
      (next.length === slots.length ||
        method === this.method ||
        !next.some((s) => s.method !== "recovery"))
    )
      throw new BackupEncryptionError(
        "Keep a primary unlock method. Unlock with another method before removing the active one.",
      );
    const master = await this.unwrap(folder, salt, slots);
    try {
      if (replacement) {
        next.push(await replacement.wrap(folder, salt, master));
        // Prove the new credential can actually recover the same master before writing.
        const verified = await replacement.unwrap(folder, salt, next);
        try {
          if (
            verified.length !== master.length ||
            verified.some((b, i) => b !== master[i])
          )
            throw new BackupEncryptionError();
        } finally {
          verified.fill(0);
        }
      }
      const vault = replacement && method === this.method ? replacement : this;
      return {
        vault,
        cipher: await this.fromMaster(folder, salt, next, master),
      };
    } finally {
      master.fill(0);
    }
  }
  async read(folder: string, value: unknown) {
    const header = value as {
      protocolVersion?: string;
      kdf?: string;
      salt: string;
      slots?: unknown;
      sealed?: unknown;
    } | null;
    if (!header || !["3.0", "4.0"].includes(header.protocolVersion ?? ""))
      throw new BackupEncryptionError(
        "Expected an encrypted library. Use a separate folder for unencrypted history.",
      );
    try {
      const { salt } = header;
      saltBytes(salt);
      if (Object.keys(header).length !== 4) throw new BackupEncryptionError();
      const slots =
        header.protocolVersion === "4.0"
          ? validateSlots(header.slots)
          : undefined;
      if (!slots && header.kdf !== kdf(this.#material))
        throw new BackupEncryptionError();
      const envelope = { salt, slots };
      const cipher = await this.folder(folder, envelope);
      const plain = await cipher.open("manifest", decode(header.sealed));
      return {
        value: JSON.parse(
          new TextDecoder("utf8", { fatal: true }).decode(plain),
        ),
        envelope,
      };
    } catch {
      throw new BackupEncryptionError();
    }
  }
}
export class FolderCipher {
  constructor(
    private key: CryptoKey,
    private app: string,
    private folder: string,
    private salt: string,
    private method: string,
    private slots?: Slot[],
  ) {}
  private aad(kind: string) {
    if (!this.slots)
      return [context, this.app, this.folder, this.method, this.salt, kind];
    const fields: unknown[] = [v4, this.app, this.folder, this.salt, kind];
    if (kind === "manifest") fields.push(this.slots);
    return fields;
  }
  seal(kind: string, bytes: Uint8Array) {
    return seal(this.key, this.aad(kind), bytes);
  }
  open(kind: string, bytes: Uint8Array) {
    return open(this.key, this.aad(kind), bytes);
  }
  async manifest(value: unknown) {
    const sealed = base64(
      await this.seal("manifest", utf8.encode(JSON.stringify(value))),
    );
    return JSON.stringify(
      this.slots
        ? { protocolVersion: "4.0", salt: this.salt, slots: this.slots, sealed }
        : { protocolVersion: "3.0", kdf: this.method, salt: this.salt, sealed },
    );
  }
  async snapshot(bytes: Uint8Array, rev: number) {
    const sealed = await this.seal("snapshot:" + rev, bytes);
    const result = zipSync({ "sealed.bin": sealed }, { level: 0 });
    if (result.length > MAX_SIZE)
      throw new BackupEncryptionError("Encrypted ZIP exceeds 256 MiB.");
    return result;
  }
  async restore(bytes: Uint8Array, rev: number, cipherHash: string) {
    // The authenticated manifest binds the entire outer ZIP before parsing.
    if ((await sha256Hex(bytes)) !== cipherHash)
      throw new BackupEncryptionError();
    const sealed = unzipSync(bytes)["sealed.bin"];
    if (!sealed) throw new BackupEncryptionError();
    return this.open("snapshot:" + rev, sealed);
  }
}
