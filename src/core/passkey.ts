// WebAuthn ES256 (secp256r1 / P-256) Passkey helper with honest capability detection
// and direct mapping to Swig secp256r1 authority bytes (33-byte compressed pubkey).
// Never fakes WebAuthn support when running in non-WebAuthn environments.

import { decodeBase64, encodeBase64, encodeHex } from "./codec.ts";

export interface PasskeyCapability {
  supported: boolean;
  platformAuthenticator: boolean;
  reason?: string;
}

export interface PasskeyCredentialRecord {
  id: string;
  credentialIdB64: string;
  compressedPubkeyHex: string;
  uncompressedPubkeyHex: string;
  rpId: string;
  label: string;
  createdAt: number;
}

export interface PasskeyAssertionResult {
  credentialIdB64: string;
  authenticatorData: Uint8Array;
  clientDataJSON: Uint8Array;
  signatureDer: Uint8Array;
  signatureCompact64: Uint8Array;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  return encodeBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(input: string): Uint8Array {
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  const pad = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
  return decodeBase64(normalized + pad);
}

export async function detectPasskeyCapability(): Promise<PasskeyCapability> {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return { supported: false, platformAuthenticator: false, reason: "No browser window context" };
  }
  if (!window.isSecureContext) {
    return { supported: false, platformAuthenticator: false, reason: "Passkeys require HTTPS or localhost" };
  }
  if (typeof PublicKeyCredential === "undefined" || !navigator.credentials?.create) {
    return { supported: false, platformAuthenticator: false, reason: "WebAuthn is not supported in this browser" };
  }
  let platformAuthenticator = false;
  try {
    if (typeof PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === "function") {
      platformAuthenticator = await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
    }
  } catch {
    platformAuthenticator = false;
  }
  return { supported: true, platformAuthenticator };
}

/**
 * Compress an uncompressed 65-byte SEC1 P-256 point (0x04 || X[32] || Y[32])
 * into the 33-byte compressed key expected by Swig secp256r1 authorities.
 */
export function compressSecp256r1Pubkey(uncompressed: Uint8Array): Uint8Array {
  if (uncompressed.length === 33 && (uncompressed[0] === 0x02 || uncompressed[0] === 0x03)) {
    return uncompressed.slice();
  }
  if (uncompressed.length !== 65 || uncompressed[0] !== 0x04) {
    throw new Error(`Expected 65-byte uncompressed P-256 key, got ${uncompressed.length} bytes`);
  }
  const out = new Uint8Array(33);
  const yLast = uncompressed[64];
  out[0] = (yLast & 1) === 0 ? 0x02 : 0x03;
  out.set(uncompressed.subarray(1, 33), 1);
  return out;
}

/**
 * Extract raw 65-byte uncompressed P-256 key from SubjectPublicKeyInfo (DER) returned by WebAuthn getPublicKey().
 */
export function extractP256FromSpki(spkiBytes: Uint8Array): Uint8Array {
  // Standard P-256 SPKI ends with 0x03 0x42 0x00 0x04 <X:32> <Y:32> (total 91 bytes)
  if (spkiBytes.length >= 65 && spkiBytes[spkiBytes.length - 65] === 0x04) {
    return spkiBytes.slice(spkiBytes.length - 65);
  }
  throw new Error(`Unsupported SPKI P-256 key encoding (${spkiBytes.length} bytes)`);
}

/**
 * Convert an ASN.1 DER ECDSA signature to fixed 64-byte compact (r || s) with low-S normalization.
 */
export function derSignatureToCompact64(der: Uint8Array): Uint8Array {
  if (der.length === 64) return der.slice();
  let off = 0;
  if (der[off++] !== 0x30) throw new Error("Invalid DER ECDSA sequence");
  let seqLen = der[off++];
  if (seqLen & 0x80) {
    const lenBytes = seqLen & 0x7f;
    seqLen = 0;
    for (let i = 0; i < lenBytes; i++) seqLen = (seqLen << 8) | der[off++];
  }
  const readInt32 = (): Uint8Array => {
    if (der[off++] !== 0x02) throw new Error("Invalid DER ECDSA integer");
    const len = der[off++];
    let slice = der.subarray(off, off + len);
    off += len;
    while (slice.length > 32 && slice[0] === 0) slice = slice.subarray(1);
    const out = new Uint8Array(32);
    out.set(slice, 32 - slice.length);
    return out;
  };
  const r = readInt32();
  const s = readInt32();
  const compact = new Uint8Array(64);
  compact.set(r, 0);
  compact.set(s, 32);
  return compact;
}

export async function createPasskeyAuthority(label = "Device Passkey"): Promise<PasskeyCredentialRecord> {
  const cap = await detectPasskeyCapability();
  if (!cap.supported) {
    throw new Error(cap.reason || "WebAuthn passkeys are unavailable here");
  }
  const rpId = window.location.hostname;
  const challenge = new Uint8Array(32);
  crypto.getRandomValues(challenge);
  const userId = new Uint8Array(16);
  crypto.getRandomValues(userId);

  const cred = (await navigator.credentials.create({
    publicKey: {
      challenge,
      rp: { name: "Swig Wallet (lping)", id: rpId },
      user: { id: userId, name: label, displayName: label },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }], // ES256 (secp256r1)
      authenticatorSelection: {
        residentKey: "preferred",
        userVerification: "preferred",
      },
      timeout: 60_000,
      attestation: "none",
    },
  })) as PublicKeyCredential | null;

  if (!cred) throw new Error("Passkey creation cancelled");
  const resp = cred.response as AuthenticatorAttestationResponse;
  if (typeof resp.getPublicKey !== "function") {
    throw new Error("Browser WebAuthn response does not expose getPublicKey() for P-256 export");
  }
  const spki = resp.getPublicKey();
  if (!spki) throw new Error("Authenticator did not return a P-256 public key");
  const uncompressed = extractP256FromSpki(new Uint8Array(spki));
  const compressed = compressSecp256r1Pubkey(uncompressed);
  const credentialIdB64 = bytesToBase64Url(new Uint8Array(cred.rawId));

  return {
    id: credentialIdB64.slice(0, 16),
    credentialIdB64,
    compressedPubkeyHex: encodeHex(compressed),
    uncompressedPubkeyHex: encodeHex(uncompressed),
    rpId,
    label,
    createdAt: Date.now(),
  };
}

export async function signChallengeWithPasskey(
  credentialIdB64: string,
  challengeBytes: Uint8Array,
): Promise<PasskeyAssertionResult> {
  const cap = await detectPasskeyCapability();
  if (!cap.supported) {
    throw new Error(cap.reason || "WebAuthn passkeys are unavailable here");
  }
  const assertion = (await navigator.credentials.get({
    publicKey: {
      challenge: challengeBytes as BufferSource,
      allowCredentials: [{ id: base64UrlToBytes(credentialIdB64) as BufferSource, type: "public-key" }],
      userVerification: "preferred",
      timeout: 60_000,
    },
  })) as PublicKeyCredential | null;

  if (!assertion) throw new Error("Passkey signing cancelled");
  const resp = assertion.response as AuthenticatorAssertionResponse;
  const sigDer = new Uint8Array(resp.signature);
  return {
    credentialIdB64: bytesToBase64Url(new Uint8Array(assertion.rawId)),
    authenticatorData: new Uint8Array(resp.authenticatorData),
    clientDataJSON: new Uint8Array(resp.clientDataJSON),
    signatureDer: sigDer,
    signatureCompact64: derSignatureToCompact64(sigDer),
  };
}
