// Encrypted local vault backed by Web Crypto API:
//   AES-256-GCM + PBKDF2-SHA256 (600,000 iterations, random 16B salt + 12B IV).
// Never persists raw secret keys in plaintext. Works in Browser, MV3 Extension, and Node 20+.

import { decodeBase58, decodeBase64, encodeBase58, encodeBase64, isValidPubkey } from "./codec.ts";
import { deriveSolanaKeypairFromMnemonic, generateSeedPhrase } from "./mnemonic.ts";
import { Keypair } from "@solana/web3.js";

export const VAULT_STORAGE_KEY = "swig_lping_vault_v1";
export const VAULT_KDF_ITERATIONS = 600_000;
export const VAULT_SALT_BYTES = 16;
export const VAULT_IV_BYTES = 12;

export interface VaultStorage {
  getItem(key: string): Promise<string | null> | string | null;
  setItem(key: string, value: string): Promise<void> | void;
  removeItem(key: string): Promise<void> | void;
}

export interface VaultAccount {
  id: string;
  label: string;
  kind: "keypair" | "watch";
  pubkey: string;
  /** base58 64-byte secretKey (only present in memory while unlocked or inside AES-256-GCM ciphertext) */
  secretKeyB58?: string;
  /** Optional BIP-39 phrase stored ONLY inside AES-256-GCM ciphertext (stripped from PublicAccountSummary & wiped on lock) */
  mnemonic?: string;
  /** Optional HD derivation path (e.g. m/44'/501'/0'/0') */
  derivationPath?: string;
  swigAddress?: string;
  createdAt: number;
}

export interface VaultPayload {
  version: 1;
  activeAccountId: string;
  accounts: VaultAccount[];
  passkeys: Array<{
    id: string;
    credentialIdB64: string;
    compressedPubkeyHex: string;
    rpId: string;
    label: string;
    createdAt: number;
  }>;
  updatedAt: number;
}

export interface EncryptedVaultEnvelope {
  version: 1;
  kdf: "PBKDF2-SHA256";
  iterations: number;
  cipher: "AES-256-GCM";
  saltB64: string;
  ivB64: string;
  ciphertextB64: string;
  /** Public-only summary so locked UI can display active pubkey without decrypting */
  publicPreview: {
    activePubkey: string | null;
    accountCount: number;
    hasWatchOnly: boolean;
    updatedAt: number;
  };
}

export interface PublicAccountSummary {
  id: string;
  label: string;
  kind: "keypair" | "watch";
  pubkey: string;
  derivationPath?: string;
  hasMnemonic?: boolean;
  swigAddress?: string;
  createdAt: number;
}

function getCrypto(): Crypto {
  if (typeof globalThis.crypto === "undefined" || !globalThis.crypto.subtle) {
    throw new Error("Web Crypto API (AES-256-GCM / PBKDF2) is unavailable in this environment");
  }
  return globalThis.crypto;
}

function randomBytes(len: number): Uint8Array {
  const out = new Uint8Array(len);
  getCrypto().getRandomValues(out);
  return out;
}

async function deriveAesKey(password: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const c = getCrypto();
  const baseKey = await c.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return c.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: salt as BufferSource,
      iterations,
      hash: "SHA-256",
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export function createBrowserStorage(): VaultStorage {
  return {
    getItem: (k) => (typeof localStorage !== "undefined" ? localStorage.getItem(k) : null),
    setItem: (k, v) => {
      if (typeof localStorage !== "undefined") localStorage.setItem(k, v);
    },
    removeItem: (k) => {
      if (typeof localStorage !== "undefined") localStorage.removeItem(k);
    },
  };
}

export function createMemoryStorage(): VaultStorage {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

export function createChromeStorage(): VaultStorage {
  return {
    getItem: async (k) => {
      const res = await chrome.storage.local.get([k]);
      return typeof res[k] === "string" ? res[k] : null;
    },
    setItem: async (k, v) => {
      await chrome.storage.local.set({ [k]: v });
    },
    removeItem: async (k) => {
      await chrome.storage.local.remove([k]);
    },
  };
}

export function createDefaultStorage(): VaultStorage {
  if (typeof globalThis !== "undefined" && "chrome" in globalThis) {
    const ch = (globalThis as { chrome?: typeof chrome }).chrome;
    if (ch?.storage?.local) return createChromeStorage();
  }
  if (typeof localStorage !== "undefined") return createBrowserStorage();
  return createMemoryStorage();
}

export function parseSecretKeyInput(input: string): Keypair {
  const trimmed = input.trim();
  if (!trimmed) throw new Error("Secret key is empty");
  if (trimmed.startsWith("[")) {
    let arr: unknown;
    try {
      arr = JSON.parse(trimmed);
    } catch {
      throw new Error("Invalid JSON secret key array");
    }
    if (!Array.isArray(arr) || arr.length !== 64 || !arr.every((n) => typeof n === "number" && n >= 0 && n <= 255)) {
      throw new Error("JSON secret key must be an array of 64 bytes");
    }
    return Keypair.fromSecretKey(Uint8Array.from(arr));
  }
  const decoded = decodeBase58(trimmed);
  if (decoded.length === 64) return Keypair.fromSecretKey(decoded);
  if (decoded.length === 32) return Keypair.fromSeed(decoded);
  throw new Error(`Expected 64-byte secret key or 32-byte seed, got ${decoded.length} bytes`);
}

export function generateAccountId(): string {
  const b = randomBytes(8);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

export function toPublicAccounts(payload: VaultPayload): PublicAccountSummary[] {
  return payload.accounts.map(({ secretKeyB58: _secret, mnemonic, ...pub }) => ({
    ...pub,
    ...(mnemonic ? { hasMnemonic: true } : {}),
  }));
}

export async function encryptVaultPayload(
  payload: VaultPayload,
  password: string,
  iterations: number = VAULT_KDF_ITERATIONS,
): Promise<EncryptedVaultEnvelope> {
  if (!password || password.length < 4) {
    throw new Error("Vault password must be at least 4 characters");
  }
  const c = getCrypto();
  const salt = randomBytes(VAULT_SALT_BYTES);
  const iv = randomBytes(VAULT_IV_BYTES);
  const key = await deriveAesKey(password, salt, iterations);
  const plaintext = new TextEncoder().encode(JSON.stringify(payload));
  const ct = await c.subtle.encrypt({ name: "AES-GCM", iv: iv as BufferSource }, key, plaintext);
  const active = payload.accounts.find((a) => a.id === payload.activeAccountId) ?? payload.accounts[0];
  return {
    version: 1,
    kdf: "PBKDF2-SHA256",
    iterations,
    cipher: "AES-256-GCM",
    saltB64: encodeBase64(salt),
    ivB64: encodeBase64(iv),
    ciphertextB64: encodeBase64(new Uint8Array(ct)),
    publicPreview: {
      activePubkey: active?.pubkey ?? null,
      accountCount: payload.accounts.length,
      hasWatchOnly: payload.accounts.some((a) => a.kind === "watch"),
      updatedAt: payload.updatedAt,
    },
  };
}

export async function decryptVaultEnvelope(
  envelope: EncryptedVaultEnvelope,
  password: string,
): Promise<VaultPayload> {
  if (!envelope || envelope.version !== 1 || envelope.cipher !== "AES-256-GCM" || envelope.kdf !== "PBKDF2-SHA256") {
    throw new Error("Unsupported vault backup format");
  }
  if (!password) throw new Error("Password is required to unlock vault");
  const salt = decodeBase64(envelope.saltB64);
  const iv = decodeBase64(envelope.ivB64);
  const ct = decodeBase64(envelope.ciphertextB64);
  const key = await deriveAesKey(password, salt, envelope.iterations);
  let plainBuf: ArrayBuffer;
  try {
    plainBuf = await getCrypto().subtle.decrypt(
      { name: "AES-GCM", iv: iv as BufferSource },
      key,
      ct as BufferSource,
    );
  } catch {
    throw new Error("Incorrect password or corrupted vault");
  }
  const parsed = JSON.parse(new TextDecoder().decode(plainBuf)) as VaultPayload;
  if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.accounts)) {
    throw new Error("Corrupted decrypted vault payload");
  }
  return parsed;
}

export class EncryptedVault {
  private readonly storage: VaultStorage;
  private readonly storageKey: string;
  private readonly iterations: number;
  private unlockedPayload: VaultPayload | null = null;
  private sessionPassword: string | null = null;

  constructor(options: { storage?: VaultStorage; storageKey?: string; iterations?: number } = {}) {
    this.storage = options.storage ?? createDefaultStorage();
    this.storageKey = options.storageKey ?? VAULT_STORAGE_KEY;
    this.iterations = options.iterations ?? VAULT_KDF_ITERATIONS;
  }

  get isUnlocked(): boolean {
    return this.unlockedPayload !== null;
  }

  async exists(): Promise<boolean> {
    return (await this.readEnvelope()) !== null;
  }

  async readEnvelope(): Promise<EncryptedVaultEnvelope | null> {
    const raw = await this.storage.getItem(this.storageKey);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as EncryptedVaultEnvelope;
      return parsed?.version === 1 && parsed.ciphertextB64 ? parsed : null;
    } catch {
      return null;
    }
  }

  async getPublicPreview(): Promise<EncryptedVaultEnvelope["publicPreview"] | null> {
    const env = await this.readEnvelope();
    return env?.publicPreview ?? null;
  }

  async createWithNewKeypair(password: string, label = "Main Key"): Promise<VaultPayload> {
    const phrase = generateSeedPhrase(128);
    return this.createWithMnemonic(password, phrase, label, 0);
  }

  async createWithMnemonic(
    password: string,
    mnemonicInput: string,
    label = "Main Wallet",
    accountIndex = 0,
    passphrase = "",
  ): Promise<VaultPayload> {
    const { keypair, path, normalizedPhrase } = await deriveSolanaKeypairFromMnemonic(
      mnemonicInput,
      accountIndex,
      passphrase,
    );
    const account: VaultAccount = {
      id: generateAccountId(),
      label,
      kind: "keypair",
      pubkey: keypair.publicKey.toBase58(),
      secretKeyB58: encodeBase58(keypair.secretKey),
      // Do not persist optional BIP-39 passphrase; store phrase only when no passphrase needed for re-derive.
      ...(passphrase ? {} : { mnemonic: normalizedPhrase }),
      derivationPath: path,
      createdAt: Date.now(),
    };
    return this.initializeWithAccount(password, account);
  }

  async createWithSecretKey(password: string, secretInput: string, label = "Imported Key"): Promise<VaultPayload> {
    const kp = parseSecretKeyInput(secretInput);
    const account: VaultAccount = {
      id: generateAccountId(),
      label,
      kind: "keypair",
      pubkey: kp.publicKey.toBase58(),
      secretKeyB58: encodeBase58(kp.secretKey),
      createdAt: Date.now(),
    };
    return this.initializeWithAccount(password, account);
  }

  async createWithWatchOnly(password: string, pubkey: string, label = "Watch Account"): Promise<VaultPayload> {
    const clean = pubkey.trim();
    if (!isValidPubkey(clean)) throw new Error("Invalid Solana public key");
    const account: VaultAccount = {
      id: generateAccountId(),
      label,
      kind: "watch",
      pubkey: clean,
      createdAt: Date.now(),
    };
    return this.initializeWithAccount(password, account);
  }

  private async initializeWithAccount(password: string, account: VaultAccount): Promise<VaultPayload> {
    const payload: VaultPayload = {
      version: 1,
      activeAccountId: account.id,
      accounts: [account],
      passkeys: [],
      updatedAt: Date.now(),
    };
    await this.savePayload(payload, password);
    this.unlockedPayload = payload;
    this.sessionPassword = password;
    return payload;
  }

  async unlock(password: string): Promise<VaultPayload> {
    const env = await this.readEnvelope();
    if (!env) throw new Error("No vault found on this device");
    const payload = await decryptVaultEnvelope(env, password);
    this.unlockedPayload = payload;
    this.sessionPassword = password;
    return payload;
  }

  lock(): void {
    // Wipe in-memory references to decrypted secrets
    if (this.unlockedPayload) {
      for (const a of this.unlockedPayload.accounts) {
        a.secretKeyB58 = undefined;
        a.mnemonic = undefined;
      }
    }
    this.unlockedPayload = null;
    this.sessionPassword = null;
  }

  getUnlockedPayload(): VaultPayload {
    if (!this.unlockedPayload) throw new Error("Vault is locked");
    return this.unlockedPayload;
  }

  getActiveAccount(): VaultAccount {
    const p = this.getUnlockedPayload();
    const acct = p.accounts.find((a) => a.id === p.activeAccountId) ?? p.accounts[0];
    if (!acct) throw new Error("Vault contains no accounts");
    return acct;
  }

  getActiveKeypair(): Keypair {
    return this.getFeePayerKeypair(this.getActiveAccount().pubkey);
  }

  /** Local signing only. Never changes the active account or exposes secrets to a popup. */
  getFeePayerKeypair(pubkey: string): Keypair {
    const acct = this.getUnlockedPayload().accounts.find((a) => a.pubkey === pubkey && a.kind === "keypair");
    if (!acct?.secretKeyB58) throw new Error("Fee payer must be a signing account in this vault");
    const kp = Keypair.fromSecretKey(decodeBase58(acct.secretKeyB58, 64));
    if (kp.publicKey.toBase58() !== pubkey) throw new Error("Fee payer key does not match its public address");
    return kp;
  }

  async addKeypair(secretInput?: string, label?: string): Promise<VaultAccount> {
    const p = this.requireMutableSession();
    const kp = secretInput ? parseSecretKeyInput(secretInput) : Keypair.generate();
    const pubkey = kp.publicKey.toBase58();
    const dup = p.accounts.find((a) => a.pubkey === pubkey && a.kind === "keypair");
    if (dup) {
      p.activeAccountId = dup.id;
      p.updatedAt = Date.now();
      await this.savePayload(p, this.sessionPassword!);
      return dup;
    }
    const account: VaultAccount = {
      id: generateAccountId(),
      label: label ?? (secretInput ? `Imported ${p.accounts.length + 1}` : `Key ${p.accounts.length + 1}`),
      kind: "keypair",
      pubkey,
      secretKeyB58: encodeBase58(kp.secretKey),
      createdAt: Date.now(),
    };
    p.accounts.push(account);
    p.activeAccountId = account.id;
    p.updatedAt = Date.now();
    await this.savePayload(p, this.sessionPassword!);
    return account;
  }

  async addFromMnemonic(
    mnemonicInput: string,
    label?: string,
    accountIndex = 0,
    passphrase = "",
  ): Promise<VaultAccount> {
    const p = this.requireMutableSession();
    const { keypair, path, normalizedPhrase } = await deriveSolanaKeypairFromMnemonic(
      mnemonicInput,
      accountIndex,
      passphrase,
    );
    const pubkey = keypair.publicKey.toBase58();
    const dup = p.accounts.find((a) => a.pubkey === pubkey && a.kind === "keypair");
    if (dup) {
      p.activeAccountId = dup.id;
      p.updatedAt = Date.now();
      await this.savePayload(p, this.sessionPassword!);
      return dup;
    }
    const account: VaultAccount = {
      id: generateAccountId(),
      label: label ?? `Wallet ${accountIndex + 1}`,
      kind: "keypair",
      pubkey,
      secretKeyB58: encodeBase58(keypair.secretKey),
      ...(passphrase ? {} : { mnemonic: normalizedPhrase }),
      derivationPath: path,
      createdAt: Date.now(),
    };
    p.accounts.push(account);
    p.activeAccountId = account.id;
    p.updatedAt = Date.now();
    await this.savePayload(p, this.sessionPassword!);
    return account;
  }

  async deriveNextAccount(label?: string): Promise<VaultAccount> {
    const p = this.requireMutableSession();
    const active = this.getActiveAccount();
    const baseMnemonic = active.mnemonic ?? p.accounts.find((a) => a.mnemonic)?.mnemonic;
    if (!baseMnemonic) {
      return this.addKeypair(undefined, label ?? `Account ${p.accounts.length + 1}`);
    }
    const existingPubkeys = new Set(p.accounts.map((a) => a.pubkey));
    let nextIdx = 0;
    while (nextIdx < 100) {
      const { keypair, path } = await deriveSolanaKeypairFromMnemonic(baseMnemonic, nextIdx);
      const pk = keypair.publicKey.toBase58();
      if (!existingPubkeys.has(pk)) {
        const account: VaultAccount = {
          id: generateAccountId(),
          label: label ?? `Wallet ${nextIdx + 1}`,
          kind: "keypair",
          pubkey: pk,
          secretKeyB58: encodeBase58(keypair.secretKey),
          mnemonic: baseMnemonic,
          derivationPath: path,
          createdAt: Date.now(),
        };
        p.accounts.push(account);
        p.activeAccountId = account.id;
        p.updatedAt = Date.now();
        await this.savePayload(p, this.sessionPassword!);
        return account;
      }
      nextIdx++;
    }
    return this.addKeypair(undefined, label ?? `Account ${p.accounts.length + 1}`);
  }

  listPublicAccounts(): PublicAccountSummary[] {
    return toPublicAccounts(this.getUnlockedPayload());
  }

  getActiveAccountId(): string {
    return this.getUnlockedPayload().activeAccountId;
  }

  async renameAccount(accountId: string, label: string): Promise<void> {
    const p = this.requireMutableSession();
    const target = p.accounts.find((a) => a.id === accountId);
    if (!target) throw new Error("Account not found in vault");
    const clean = label.trim().slice(0, 32);
    if (!clean) throw new Error("Label cannot be empty");
    target.label = clean;
    p.updatedAt = Date.now();
    await this.savePayload(p, this.sessionPassword!);
  }

  async removeAccount(accountId: string): Promise<VaultPayload> {
    const p = this.requireMutableSession();
    if (p.accounts.length <= 1) {
      throw new Error("Cannot remove the last account in vault");
    }
    const idx = p.accounts.findIndex((a) => a.id === accountId);
    if (idx < 0) throw new Error("Account not found in vault");
    p.accounts.splice(idx, 1);
    if (p.activeAccountId === accountId) {
      p.activeAccountId = p.accounts[0].id;
    }
    p.updatedAt = Date.now();
    await this.savePayload(p, this.sessionPassword!);
    return p;
  }

  exportAccountSecret(accountId: string): {
    pubkey: string;
    secretKeyB58?: string;
    mnemonic?: string;
    derivationPath?: string;
  } {
    const p = this.requireMutableSession();
    const target = p.accounts.find((a) => a.id === accountId);
    if (!target) throw new Error("Account not found in vault");
    return {
      pubkey: target.pubkey,
      secretKeyB58: target.secretKeyB58,
      mnemonic: target.mnemonic,
      derivationPath: target.derivationPath,
    };
  }

  async addWatchOnly(pubkey: string, label = "Watch Account"): Promise<VaultAccount> {
    const p = this.requireMutableSession();
    const clean = pubkey.trim();
    if (!isValidPubkey(clean)) throw new Error("Invalid Solana public key");
    const account: VaultAccount = {
      id: generateAccountId(),
      label,
      kind: "watch",
      pubkey: clean,
      createdAt: Date.now(),
    };
    p.accounts.push(account);
    p.activeAccountId = account.id;
    p.updatedAt = Date.now();
    await this.savePayload(p, this.sessionPassword!);
    return account;
  }

  async setActiveAccount(accountId: string): Promise<VaultAccount> {
    const p = this.requireMutableSession();
    const target = p.accounts.find((a) => a.id === accountId);
    if (!target) throw new Error("Account not found in vault");
    p.activeAccountId = target.id;
    p.updatedAt = Date.now();
    await this.savePayload(p, this.sessionPassword!);
    return target;
  }

  async setAccountSwigAddress(accountId: string, swigAddress: string): Promise<void> {
    const p = this.requireMutableSession();
    const target = p.accounts.find((a) => a.id === accountId);
    if (!target) throw new Error("Account not found in vault");
    if (swigAddress && !isValidPubkey(swigAddress)) throw new Error("Invalid Swig address");
    target.swigAddress = swigAddress || undefined;
    p.updatedAt = Date.now();
    await this.savePayload(p, this.sessionPassword!);
  }

  async addPasskeyRecord(record: VaultPayload["passkeys"][number]): Promise<void> {
    const p = this.requireMutableSession();
    p.passkeys.push(record);
    p.updatedAt = Date.now();
    await this.savePayload(p, this.sessionPassword!);
  }

  async exportBackup(): Promise<string> {
    const env = await this.readEnvelope();
    if (!env) throw new Error("No encrypted vault to export");
    return JSON.stringify(env, null, 2);
  }

  async importBackup(backupJson: string, password: string): Promise<VaultPayload> {
    let env: EncryptedVaultEnvelope;
    try {
      env = JSON.parse(backupJson) as EncryptedVaultEnvelope;
    } catch {
      throw new Error("Invalid vault backup JSON");
    }
    const payload = await decryptVaultEnvelope(env, password);
    await this.storage.setItem(this.storageKey, JSON.stringify(env));
    this.unlockedPayload = payload;
    this.sessionPassword = password;
    return payload;
  }

  async clear(): Promise<void> {
    this.lock();
    await this.storage.removeItem(this.storageKey);
  }

  private requireMutableSession(): VaultPayload {
    if (!this.unlockedPayload || !this.sessionPassword) {
      throw new Error("Vault is locked");
    }
    return this.unlockedPayload;
  }

  private async savePayload(payload: VaultPayload, password: string): Promise<void> {
    const env = await encryptVaultPayload(payload, password, this.iterations);
    await this.storage.setItem(this.storageKey, JSON.stringify(env));
  }
}
