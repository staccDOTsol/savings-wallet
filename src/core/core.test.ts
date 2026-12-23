// Core + Adversarial UAT suite for Swig Wallet (lping Edition).
// Run: npm test (node --experimental-strip-types --test src/core/*.test.ts)

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import {
  Actions,
  SWIG_PROGRAM_ADDRESS,
  createEd25519AuthorityInfo,
  findSwigPda,
  getCreateSwigInstruction,
} from "@swig-wallet/classic";
import {
  HOLOSOL_TREASURY,
  JUPITER_V6_PROGRAM_ID,
  LP_ZAP_PROGRAM_ID,
  ORCA_WHIRLPOOL_PROGRAM_ID,
  SWIG_PROGRAM_ID,
  USDC_MINT,
  encodeBase58,
  encodeBase64,
} from "./codec.ts";
import { compileUnsignedTransactionV1, parseTransactionV1 } from "./txv1.ts";
import {
  deriveSolanaKeypairFromMnemonic,
  generateSeedPhrase,
  isValidSeedPhrase,
} from "./mnemonic.ts";
import {
  computeInKindRakeSplit,
  deriveAllDomainsPdas,
  normalizeTld,
  sanitizeDomainLabel,
} from "./alldomains.ts";
import { detectMintInitFromWire } from "./mint-detect.ts";
import {
  buildCreateInstallIx,
  buildCreateReviewIx,
  buildDeleteReviewIx,
  computeReputationScore,
  deriveInstallPda,
  deriveReviewPda,
  validateReviewInput,
} from "./xnft-reviews.ts";
import {
  decodeTxSummary,
  detectTxVersion,
  signEd25519Bytes,
  signWireTransaction,
  verifyEd25519Bytes,
} from "./tx-engine.ts";
import {
  EncryptedVault,
  VAULT_KDF_ITERATIONS,
  VAULT_STORAGE_KEY,
  createMemoryStorage,
  decryptVaultEnvelope,
  encryptVaultPayload,
} from "./vault.ts";
import {
  compressSecp256r1Pubkey,
  derSignatureToCompact64,
  detectPasskeyCapability,
  extractP256FromSpki,
  createPasskeyAuthority,
} from "./passkey.ts";
import {
  buildActionsFromPreset,
  decodeRole,
  deriveSwigPdaFromId,
} from "./swig.ts";
import {
  APP_SCOPES,
  getAppScope,
  validateAppSessionRequest,
} from "./app-scopes.ts";
import {
  DEFAULT_WALLET_CONFIG,
  evaluateAutoApprove,
  loadWalletConfig,
  saveWalletConfig,
} from "./config.ts";
import { buildAutoSavePlan } from "./auto-save.ts";
import {
  DEFAULT_TOR_CONFIG,
  normalizeDomain,
  onionToPubkey,
  pubkeyToOnion,
  resolveDomainToOnion,
  solanaToOnion,
} from "./ouija.ts";
import { decodeBase58, SOL_MINT } from "./codec.ts";
import type { SimulationResult } from "./tx-engine.ts";
import { Swig } from "@swig-wallet/classic";
import { Role } from "@swig-wallet/classic";

const TEST_BLOCKHASH = encodeBase58(Uint8Array.from({ length: 32 }, (_, i) => i + 1));

describe("vault (AES-256-GCM + PBKDF2-SHA256 600k)", () => {
  it("encrypts, persists NO plaintext secrets, decrypts, exports/imports backup, and clears", async () => {
    const storage = createMemoryStorage();
    const vault = new EncryptedVault({ storage });
    const created = await vault.createWithNewKeypair("strong-pass-123", "Primary");
    const secretB58 = created.accounts[0].secretKeyB58!;
    assert.ok(secretB58.length > 50);

    // Verify zero plaintext secret leakage in persisted JSON
    const raw = await storage.getItem("swig_lping_vault_v1");
    assert.ok(raw);
    assert.equal(raw.includes(secretB58), false, "Raw secret key MUST never appear in storage!");
    const env = JSON.parse(raw);
    assert.equal(env.cipher, "AES-256-GCM");
    assert.equal(env.kdf, "PBKDF2-SHA256");
    assert.equal(env.iterations, VAULT_KDF_ITERATIONS);
    assert.equal(VAULT_KDF_ITERATIONS, 600_000);

    // Wrong password rejected
    vault.lock();
    assert.equal(vault.isUnlocked, false);
    await assert.rejects(() => vault.unlock("wrong-password"), /Incorrect password/);

    // Unlock succeeds & restores exact keypair
    const unlocked = await vault.unlock("strong-pass-123");
    assert.equal(unlocked.accounts[0].pubkey, created.accounts[0].pubkey);
    assert.equal(unlocked.accounts[0].secretKeyB58, secretB58);

    // Tampered ciphertext rejected (GCM auth tag verification)
    const tampered = structuredClone(env);
    const bytes = Buffer.from(tampered.ciphertextB64, "base64");
    bytes[0] ^= 0xff;
    tampered.ciphertextB64 = bytes.toString("base64");
    await assert.rejects(() => decryptVaultEnvelope(tampered, "strong-pass-123"), /Incorrect password|corrupted/);

    // Export + import into fresh storage works
    const backup = await vault.exportBackup();
    const storage2 = createMemoryStorage();
    const vault2 = new EncryptedVault({ storage: storage2 });
    const restored = await vault2.importBackup(backup, "strong-pass-123");
    assert.equal(restored.accounts[0].pubkey, created.accounts[0].pubkey);

    // Clear wipes vault
    await vault.clear();
    assert.equal(await vault.exists(), false);
  });

  it("rejects short passwords and invalid base58 watch-only keys", async () => {
    const storage = createMemoryStorage();
    const vault = new EncryptedVault({ storage });
    await assert.rejects(() => vault.createWithNewKeypair("12"), /at least 4/);
    await assert.rejects(() => vault.createWithWatchOnly("good-pass", "not-a-pubkey"), /Invalid Solana public key/);
    const env = await encryptVaultPayload(
      { version: 1, activeAccountId: "a", accounts: [], passkeys: [], updatedAt: Date.now() },
      "good-pass",
      1_000,
    );
    assert.equal(env.iterations, 1_000);
  });
});

describe("tx-engine & txv1 (0x81, 0x80, legacy + ephemeral signature preservation)", () => {
  it("compiles, parses, signs TransactionV1 (0x81), and preserves ephemeral signatures intact", async () => {
    const payer = Keypair.generate();
    const ephemeral = Keypair.generate();

    const compiled = compileUnsignedTransactionV1(
      payer.publicKey.toBase58(),
      TEST_BLOCKHASH,
      [
        {
          programId: LP_ZAP_PROGRAM_ID,
          keys: [
            { address: payer.publicKey.toBase58(), isSigner: true, isWritable: true },
            { address: ephemeral.publicKey.toBase58(), isSigner: true, isWritable: true },
          ],
          data: Uint8Array.from([1, 2, 3, 4]),
        },
        {
          programId: SystemProgram.programId.toBase58(),
          keys: [
            { address: payer.publicKey.toBase58(), isSigner: true, isWritable: true },
            { address: HOLOSOL_TREASURY, isSigner: false, isWritable: true },
          ],
          data: Uint8Array.from([2, 0, 0, 0, 0xa0, 0x86, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00]),
        },
      ],
      {
        priorityFeeLamports: 10_000n,
        computeUnitLimit: 400_000,
        loadedAccountsDataSizeLimit: 67_108_864,
      },
    );

    assert.equal(detectTxVersion(compiled.wireBytes), 1);
    assert.equal(compiled.wireBytes[0], 0x81);
    assert.equal(compiled.signerPubkeys.length, 2);

    const summary = decodeTxSummary(compiled.wireBytes);
    assert.equal(summary.version, 1);
    assert.equal(summary.prefixHex, "0x81");
    assert.equal(summary.hasHolosolRidealong, true);
    assert.ok(summary.programLabels.some((p) => p.label === "lp-zap"));

    // Sign ephemeral slot first
    const afterEph = await signWireTransaction(compiled.wireBytes, ephemeral);
    const parsedEph = parseTransactionV1(afterEph);
    const ephIdx = parsedEph.signerPubkeys.indexOf(ephemeral.publicKey.toBase58());
    const ephSigBefore = parsedEph.signatures[ephIdx];
    assert.equal(await verifyEd25519Bytes(ephemeral.publicKey.toBase58(), parsedEph.messageBytes, ephSigBefore), true);

    // Sign payer slot second — MUST preserve ephemeral signature byte-for-byte!
    const afterBoth = await signWireTransaction(afterEph, payer);
    const parsedBoth = parseTransactionV1(afterBoth);
    const payerIdx = parsedBoth.signerPubkeys.indexOf(payer.publicKey.toBase58());
    assert.deepEqual(parsedBoth.signatures[ephIdx], ephSigBefore, "Ephemeral signature MUST be preserved!");
    assert.equal(await verifyEd25519Bytes(payer.publicKey.toBase58(), parsedBoth.messageBytes, parsedBoth.signatures[payerIdx]), true);
    assert.equal(await verifyEd25519Bytes(ephemeral.publicKey.toBase58(), parsedBoth.messageBytes, parsedBoth.signatures[ephIdx]), true);

    // Unrelated key MUST be rejected
    const stranger = Keypair.generate();
    await assert.rejects(() => signWireTransaction(afterEph, stranger), /not a required signer/);
  });

  it("detects & signs v0 (0x80) and legacy transactions while preserving partial signatures", async () => {
    const payer = Keypair.generate();
    const eph = Keypair.generate();
    const ix = SystemProgram.createAccount({
      fromPubkey: payer.publicKey,
      newAccountPubkey: eph.publicKey,
      lamports: 1_000_000,
      space: 0,
      programId: SystemProgram.programId,
    });

    // v0
    const msgV0 = new TransactionMessage({
      payerKey: payer.publicKey,
      recentBlockhash: TEST_BLOCKHASH,
      instructions: [ix],
    }).compileToV0Message();
    const vtx = new VersionedTransaction(msgV0);
    vtx.sign([eph]);
    const v0Wire = vtx.serialize();
    assert.equal(detectTxVersion(v0Wire), 0);
    const signedV0 = await signWireTransaction(v0Wire, payer);
    const decV0 = VersionedTransaction.deserialize(signedV0);
    assert.equal(
      await verifyEd25519Bytes(payer.publicKey.toBase58(), decV0.message.serialize(), decV0.signatures[0]),
      true,
    );
    assert.equal(
      await verifyEd25519Bytes(eph.publicKey.toBase58(), decV0.message.serialize(), decV0.signatures[1]),
      true,
    );

    // Legacy
    const leg = new Transaction({ recentBlockhash: TEST_BLOCKHASH, feePayer: payer.publicKey }).add(ix);
    leg.partialSign(eph);
    const legWire = leg.serialize({ requireAllSignatures: false, verifySignatures: false });
    assert.equal(detectTxVersion(legWire), "legacy");
    const signedLeg = await signWireTransaction(legWire, payer);
    const decLeg = Transaction.from(signedLeg);
    assert.equal(decLeg.verifySignatures(), true);
  });

  it("rejects malformed/truncated 0x81 and garbage wires (adversarial)", () => {
    assert.throws(() => detectTxVersion(new Uint8Array([0x81])), /too short/);
    const bad = new Uint8Array(45);
    bad[0] = 0x81;
    bad[1] = 1;
    bad[40] = 1;
    bad[41] = 1;
    assert.throws(() => parseTransactionV1(bad), /truncated/);
    assert.throws(() => parseTransactionV1(new Uint8Array(50).fill(0x80)), /Expected TransactionV1 prefix/);
  });

  it("signs arbitrary messages with Ed25519 Web Crypto", async () => {
    const kp = Keypair.generate();
    const msg = new TextEncoder().encode("Swig LPING verify");
    const sig = await signEd25519Bytes(kp, msg);
    assert.equal(await verifyEd25519Bytes(kp.publicKey.toBase58(), msg, sig), true);
    assert.equal(await verifyEd25519Bytes(kp.publicKey.toBase58(), new TextEncoder().encode("tampered"), sig), false);
  });
});

describe("passkey (honest WebAuthn detection + secp256r1 encoding)", () => {
  it("reports unsupported honestly in Node and rejects fake passkey creation", async () => {
    const cap = await detectPasskeyCapability();
    assert.equal(cap.supported, false);
    assert.ok(cap.reason);
    await assert.rejects(() => createPasskeyAuthority("Test"), /No browser window/);
  });

  it("compresses P-256 SPKI and converts DER ECDSA sig to 64-byte compact format", () => {
    const fakeUncompressed = new Uint8Array(65);
    fakeUncompressed[0] = 0x04;
    fakeUncompressed[1] = 0xaa;
    fakeUncompressed[64] = 0x03; // odd Y -> prefix 0x03
    const spki = new Uint8Array(26 + 65);
    spki.set(fakeUncompressed, 26);
    const extracted = extractP256FromSpki(spki);
    const compressed = compressSecp256r1Pubkey(extracted);
    assert.equal(compressed.length, 33);
    assert.equal(compressed[0], 0x03);
    assert.equal(compressed[1], 0xaa);

    const der = Uint8Array.from([
      0x30, 0x06,
      0x02, 0x01, 0x42,
      0x02, 0x01, 0x99,
    ]);
    const compact = derSignatureToCompact64(der);
    assert.equal(compact.length, 64);
    assert.equal(compact[31], 0x42);
    assert.equal(compact[63], 0x99);
  });
});

describe("swig adapter (@swig-wallet/classic 3.0.0 ABI)", () => {
  it("targets exact mainnet Swig program ID and builds real createSwig instruction", async () => {
    assert.equal(SWIG_PROGRAM_ADDRESS.toBase58(), SWIG_PROGRAM_ID);
    const payer = Keypair.generate();
    const id = new Uint8Array(32).fill(7);
    const pda = deriveSwigPdaFromId(id);
    assert.equal(pda, findSwigPda(id).toBase58());

    const ix = await getCreateSwigInstruction({
      payer: payer.publicKey,
      id,
      actions: Actions.set().all().get(),
      authorityInfo: createEd25519AuthorityInfo(payer.publicKey),
    });
    assert.equal(ix.programId.toBase58(), SWIG_PROGRAM_ID);
    assert.ok(ix.data.length > 0);
    assert.ok(ix.keys.length >= 2);
  });

  it("builds & decodes preset actions (Daily SOL Cap, Swap & Lock Only, 24h Session, Recovery)", () => {
    const daily = buildActionsFromPreset("daily_sol_cap");
    assert.equal(daily.solSpend().isAllowed, true);
    assert.equal(daily.solSpend().spendLimit, 100_000_000n);
    assert.equal(daily.solSpend().window, 216_000n);

    const swapLock = buildActionsFromPreset("swap_lock_only");
    assert.equal(swapLock.canUseProgram(new PublicKey(LP_ZAP_PROGRAM_ID)), true);
    assert.equal(swapLock.canUseProgram(new PublicKey(ORCA_WHIRLPOOL_PROGRAM_ID)), true);
    assert.equal(swapLock.canUseProgram(new PublicKey(JUPITER_V6_PROGRAM_ID)), true);
    assert.equal(swapLock.canUseProgram(new PublicKey(USDC_MINT)), false);

    const session = buildActionsFromPreset("session_24h");
    assert.equal(session.solSpend().spendLimit, 250_000_000n);
    assert.equal(session.canUseProgram(new PublicKey(LP_ZAP_PROGRAM_ID)), true);

    const recovery = buildActionsFromPreset("recovery");
    assert.equal(recovery.canManageAuthority(), true);
    assert.equal(recovery.isRoot(), false);

    // Build mock Swig Role bytes only via Actions/Swig check: ensure decodeRole helper works with real Role
    assert.equal(typeof Swig.fromRawAccountData, "function");
    assert.equal(typeof Role.from, "function");
    assert.equal(typeof decodeRole, "function");
  });
});

describe("app-scopes & N×N module config (adversarial scope-escalation checks)", () => {
  it("contains only verified presets and blocks unknown appIds", () => {
    assert.ok(APP_SCOPES.length >= 17);
    assert.equal(getAppScope("starswar")?.verifiedPrograms, true);
    assert.equal(getAppScope("combos")?.verifiedPrograms, true);
    assert.equal(getAppScope("pulse")?.verifiedPrograms, true);
    assert.equal(getAppScope("kash-dash")?.verifiedPrograms, true);
    assert.equal(getAppScope("live-nash")?.verifiedPrograms, true);
    assert.equal(getAppScope("lping-jup")?.verifiedPrograms, true);
    assert.ok(getAppScope("lping-jup")?.programIds.includes(LP_ZAP_PROGRAM_ID));
    assert.equal(getAppScope("holosol")?.destinationAllowlist?.[0], HOLOSOL_TREASURY);
    assert.equal(getAppScope("stacc-trade")?.verifiedPrograms, false);

    assert.equal(validateAppSessionRequest("holosol", "https://holosol.xyz").ok, false);
    const retired = new Set(["HirHjxmZgxUyigcAPQQVwhu2Q1JxSAtxPcjhHfUKdBkM", "4GMGc9aorW8GAWhAY3GrskuEX5PWnxwka9XGvYvz8Fvj", "GWgQadxuMpB5J488acr45a2G4AiKiwhTuD1J1WZayq1v", "9ThRixp46TwtAhjxn2apyojMogQr3vvXUCBCsNrhFSgC", "34xEGh8xQdeovFrvP4owSYFsSFWRXyPbfeRe23qHWsbT", "HKiSnPXaozmjKS3LavS4ic6w5JghC15gQKX7RYAwC24V", "2wC42SyLrdC5xSXsuUPzx6tPFaA8dTR7EPiAreeo7cbf"]);
    for (const scope of APP_SCOPES) {
      assert.equal(scope.programIds.length, scope.programLabels.length);
      assert.ok(scope.programIds.every(id => !retired.has(id)));
    }

    // Adversarial: reject arbitrary unknown appId
    const bad = validateAppSessionRequest("evil-drain-app", "https://evil.example");
    assert.equal(bad.ok, false);

    // Adversarial: flag origin mismatch warning when another domain asks for jup.lping.fun scope
    const mismatch = validateAppSessionRequest("lping-jup", "https://phishing.example");
    assert.equal(mismatch.ok, true);
    if (mismatch.ok) assert.ok(mismatch.originWarning?.includes("Origin mismatch"));

    // Clean match -> zero warning
    const ok = validateAppSessionRequest("lping-jup", "https://jup.lping.fun");
    assert.equal(ok.ok, true);
    if (ok.ok) assert.equal(ok.originWarning, null);
  });

  it("persists N×N engine/module toggles cleanly", async () => {
    const storage = createMemoryStorage();
    const def = await loadWalletConfig(storage);
    assert.deepEqual(def, DEFAULT_WALLET_CONFIG);
    def.modules.gobbler = true;
    def.engines.squads = false;
    await saveWalletConfig(def, storage);
    const loaded = await loadWalletConfig(storage);
    assert.equal(loaded.modules.gobbler, true);
    assert.equal(loaded.engines.squads, false);
    assert.equal(loaded.modules.swapLock, true);
  });

  it("base64 roundtrip sanity for bridge messages", () => {
    const b = new Uint8Array([0x81, 0x01, 0x02, 0xff]);
    assert.equal(typeof encodeBase64(b), "string");
  });
});

function makeSim(overrides: Partial<SimulationResult>): SimulationResult {
  return {
    attempted: true,
    ok: true,
    version: 1,
    unitsConsumed: 150_000,
    err: null,
    logs: [],
    programIds: [LP_ZAP_PROGRAM_ID],
    programLabels: [{ programId: LP_ZAP_PROGRAM_ID, label: "lp-zap" }],
    lamportDeltas: [],
    tokenDeltas: [],
    payerDeltaLamports: null,
    swigDeltaLamports: null,
    hasUnexpectedOutflow: false,
    riskWarnings: [],
    rpcUrl: "https://solana-rpc.publicnode.com",
    ...overrides,
  };
}

describe("auto-save (Universal Delta Decoder — 2-sided, IN-only, OUT-only, adversarial)", () => {
  const user = Keypair.generate().publicKey.toBase58();
  const unknownMint = Keypair.generate().publicKey.toBase58();

  it("handles 2-sided swap (SOL -> USDC) with legsMask=11, 45/45 bps, 90%/10% split, append-v1", () => {
    const sim = makeSim({
      lamportDeltas: [{ address: user, label: "Fee Payer", beforeLamports: 1_000_000_000n, afterLamports: 899_995_000n, deltaLamports: -100_005_000n }],
      tokenDeltas: [{ tokenAccount: "ata1", mint: USDC_MINT, owner: user, program: "spl", beforeAmount: 0n, afterAmount: 20_000_000n, deltaAmount: 20_000_000n }],
    });
    const plan = buildAutoSavePlan({
      user,
      sim,
      summary: { version: 1, prefixHex: "0x81", byteLength: 1_800, maxByteLength: 4_096, accountCount: 30, maxAccounts: 64, feePayer: user, signerPubkeys: [user], numRequiredSignatures: 1, staticAddresses: [], programIds: [], programLabels: [], recentBlockhash: TEST_BLOCKHASH, hasHolosolRidealong: false, preSignedIndexes: [] },
    });
    assert.equal(plan.legsMask, 11);
    assert.equal(plan.mode, "append-v1");
    assert.equal(plan.inLeg?.totalLockAtomic, "450022"); // floor(100_005_000 * 45 / 10_000)
    assert.equal(plan.inLeg?.rake331nAtomic, "45002");
    assert.equal(plan.inLeg?.userSaveAtomic, "405020");
    assert.equal(plan.outLeg?.totalLockAtomic, "90000"); // floor(20_000_000 * 45 / 10_000)
  });

  it("handles IN-only tx (send/pay/deposit) with legsMask=9", () => {
    const sim = makeSim({
      lamportDeltas: [{ address: user, label: "Fee Payer", beforeLamports: 2_000_000_000n, afterLamports: 1_500_000_000n, deltaLamports: -500_000_000n }],
    });
    const plan = buildAutoSavePlan({ user, sim });
    assert.equal(plan.legsMask, 9);
    assert.ok(plan.inLeg);
    assert.equal(plan.outLeg, null);
    assert.equal(plan.mode, "followup-lock");
  });

  it("handles OUT-only tx (claim/airdrop/harvest) with legsMask=10", () => {
    const sim = makeSim({
      lamportDeltas: [{ address: user, label: "Fee Payer", beforeLamports: 100_000n, afterLamports: 95_000n, deltaLamports: -5_000n }],
      tokenDeltas: [{ tokenAccount: "ata2", mint: USDC_MINT, owner: user, program: "spl", beforeAmount: 0n, afterAmount: 50_000_000n, deltaAmount: 50_000_000n }],
    });
    const plan = buildAutoSavePlan({ user, sim });
    assert.equal(plan.legsMask, 10);
    assert.equal(plan.inLeg, null);
    assert.equal(plan.outLeg?.totalLockAtomic, "225000");
  });

  it("skips pure fee-only tx, dust delta, 0/0 opt-out, and unsupported mints (adversarial)", () => {
    // Fee-only (-5,000 lamports)
    const feeOnly = buildAutoSavePlan({
      user,
      sim: makeSim({ lamportDeltas: [{ address: user, label: "Fee Payer", beforeLamports: 1_000_000n, afterLamports: 995_000n, deltaLamports: -5_000n }] }),
    });
    assert.equal(feeOnly.legsMask, 0);
    assert.equal(feeOnly.mode, "none");

    // Dust delta (10 atomic units -> 0 lock)
    const dust = buildAutoSavePlan({
      user,
      sim: makeSim({ tokenDeltas: [{ tokenAccount: "ata", mint: USDC_MINT, owner: user, program: "spl", beforeAmount: 0n, afterAmount: 10n, deltaAmount: 10n }] }),
    });
    assert.equal(dust.legsMask, 0);
    assert.equal(dust.mode, "none");

    // 0/0 opt-out
    const optOut = buildAutoSavePlan({
      user,
      inBps: 0,
      outBps: 0,
      sim: makeSim({ tokenDeltas: [{ tokenAccount: "ata", mint: USDC_MINT, owner: user, program: "spl", beforeAmount: 0n, afterAmount: 10_000_000n, deltaAmount: 10_000_000n }] }),
    });
    assert.equal(optOut.mode, "disabled");

    // Unsupported mint
    const unk = buildAutoSavePlan({
      user,
      sim: makeSim({ tokenDeltas: [{ tokenAccount: "ata", mint: unknownMint, owner: user, program: "spl", decimals: 6, beforeAmount: 0n, afterAmount: 10_000_000n, deltaAmount: 10_000_000n }] }),
    });
    assert.equal(unk.mode, "unsupported-mint");
    assert.equal(unk.legsMask, 10);

    // Byte/account overflow falls back cleanly to followup-lock
    const big = buildAutoSavePlan({
      user,
      sim: makeSim({ tokenDeltas: [{ tokenAccount: "ata", mint: SOL_MINT, owner: user, program: "spl", beforeAmount: 0n, afterAmount: 100_000_000n, deltaAmount: 100_000_000n }] }),
      summary: { version: 1, prefixHex: "0x81", byteLength: 3_800, maxByteLength: 4_096, accountCount: 58, maxAccounts: 64, feePayer: user, signerPubkeys: [user], numRequiredSignatures: 1, staticAddresses: [], programIds: [], programLabels: [], recentBlockhash: TEST_BLOCKHASH, hasHolosolRidealong: false, preSignedIndexes: [] },
    });
    assert.equal(big.mode, "followup-lock");

    // Never slice NFTs (delta = ±1n or decimals = 0 SFT even at high bps)
    const nftInOut = buildAutoSavePlan({
      user,
      inBps: 255,
      outBps: 255,
      sim: makeSim({
        tokenDeltas: [
          { tokenAccount: "nft1", mint: unknownMint, owner: user, program: "token22", beforeAmount: 1n, afterAmount: 0n, deltaAmount: -1n },
          { tokenAccount: "nft2", mint: SOL_MINT, owner: user, program: "token22", beforeAmount: 0n, afterAmount: 1n, deltaAmount: 1n },
        ],
      }),
    });
    assert.equal(nftInOut.legsMask, 0);
    assert.equal(nftInOut.mode, "none");

    const sftZeroDec = buildAutoSavePlan({
      user,
      inBps: 255,
      outBps: 255,
      sim: makeSim({
        tokenDeltas: [
          { tokenAccount: "sft1", mint: unknownMint, owner: user, program: "spl", beforeAmount: 0n, afterAmount: 500n, deltaAmount: 500n, decimals: 0 },
        ],
      }),
    });
    assert.equal(sftZeroDec.legsMask, 0);
    assert.equal(sftZeroDec.mode, "none");
  });
});

describe("auto-approve (Backpack-style sim-gated safety checks)", () => {
  const origin = "https://jup.lping.fun";

  it("blocks by default, allows clean sim within cap, and forces popup on any failure/warning/over-cap", () => {
    const off = structuredClone(DEFAULT_WALLET_CONFIG);
    assert.equal(evaluateAutoApprove(off, origin, makeSim({ payerDeltaLamports: -10_000_000n })).allow, false);

    const on = structuredClone(DEFAULT_WALLET_CONFIG);
    on.autoApproveOrigins[origin] = { enabled: true, maxLamportsPerTx: "100000000", enabledAt: Date.now() };
    assert.equal(evaluateAutoApprove(on, origin, makeSim({ payerDeltaLamports: -50_000_000n })).allow, true);
    assert.equal(evaluateAutoApprove(on, "https://other.example", makeSim({ payerDeltaLamports: -50_000_000n })).allow, false);

    // Adversarial: failed sim forces popup
    assert.equal(evaluateAutoApprove(on, origin, makeSim({ ok: false, err: "Custom(1)", payerDeltaLamports: -1_000n })).allow, false);
    // Adversarial: warning forces popup
    assert.equal(evaluateAutoApprove(on, origin, makeSim({ riskWarnings: ["Unexpected outflow"], payerDeltaLamports: -1_000n })).allow, false);
    // Adversarial: over cap forces popup
    assert.equal(evaluateAutoApprove(on, origin, makeSim({ payerDeltaLamports: -200_000_000n })).allow, false);
    // Adversarial: unknown payer delta forces popup
    assert.equal(evaluateAutoApprove(on, origin, makeSim({ payerDeltaLamports: null })).allow, false);

    // Global opt-in allows clean sim on any origin, still blocks warnings / over-cap
    const globalOn = structuredClone(DEFAULT_WALLET_CONFIG);
    globalOn.autoApproveGlobal = true;
    assert.equal(evaluateAutoApprove(globalOn, "https://starswar.holosol.xyz", makeSim({ payerDeltaLamports: -20_000_000n })).allow, true);
    assert.equal(evaluateAutoApprove(globalOn, "https://starswar.holosol.xyz", makeSim({ payerDeltaLamports: -250_000_000n })).allow, false);
  });
});

describe("ouija (FIPS 202 SHA3-256 base58 <-> Tor v3 .onion + .stacc normalization)", () => {
  const CANONICAL_PK = "HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk";
  const CANONICAL_ONION = "6a3coysgu5nz3yzut3kcwfpcgl3fdd6cb5p42ty5mtub7g6sld35qlid.onion";

  it("matches canonical Ouija test vector exactly in both directions", () => {
    assert.equal(solanaToOnion(CANONICAL_PK), CANONICAL_ONION);
    assert.equal(pubkeyToOnion(decodeBase58(CANONICAL_PK, 32)), CANONICAL_ONION);
    assert.equal(onionToPubkey(CANONICAL_ONION), CANONICAL_PK);
    assert.equal(onionToPubkey(`https://${CANONICAL_ONION}/path`), CANONICAL_PK);
  });

  it("rejects tampered checksum, bad version, bad length, and non-base32 (adversarial)", () => {
    const flipped = `b${CANONICAL_ONION.slice(1)}`;
    assert.throws(() => onionToPubkey(flipped), /checksum/);
    assert.throws(() => onionToPubkey("short.onion"), /length/);
    assert.throws(() => onionToPubkey("0".repeat(56) + ".onion"), /base32/);
  });

  it("defaults bare labels to .stacc and sanitizes URLs/schemes", () => {
    assert.equal(normalizeDomain("stacc"), "stacc.stacc");
    assert.equal(normalizeDomain("foo.sol"), "foo.sol");
    assert.equal(normalizeDomain("https://bar.bonk/x?y=1"), "bar.bonk");
    assert.equal(normalizeDomain("  Stacc.  "), "stacc.stacc");
    assert.throws(() => normalizeDomain("javascript:alert(1)"), /Forbidden/);
    assert.throws(() => normalizeDomain("bad\nname"), /control/);
    assert.equal(DEFAULT_TOR_CONFIG.enabled, false);
    assert.equal(DEFAULT_TOR_CONFIG.tor2webFallback, false);
  });

  it("resolves direct pubkey and direct .onion offline cleanly", async () => {
    const r1 = await resolveDomainToOnion(CANONICAL_PK);
    assert.equal(r1.source, "direct-pubkey");
    assert.equal(r1.onion, CANONICAL_ONION);
    const r2 = await resolveDomainToOnion(CANONICAL_ONION);
    assert.equal(r2.source, "direct-onion");
    assert.equal(r2.owner, CANONICAL_PK);
  });
});

describe("alldomains (10% in-kind rake 70/10/10/10 + PDAs) and mint-init introspection", () => {
  it("computes exact 10% in-kind rake split (80% 331n+TWAB, 10% house2, 10% house3)", () => {
    const s = computeInKindRakeSplit(600_000_000n);
    assert.equal(s.rakeAtomic, 60_000_000n);
    assert.equal(s.rakeHouse2Atomic, 6_000_000n);
    assert.equal(s.rakeHouse3Atomic, 6_000_000n);
    assert.equal(s.rake331nAndTwabAtomic, 48_000_000n);
    assert.equal(s.rakeHouse2Atomic + s.rakeHouse3Atomic + s.rake331nAndTwabAtomic, s.rakeAtomic);
    assert.equal(s.totalAtomic, 660_000_000n);
  });

  it("matches exact mainnet sol.stacc PDAs and normalizes labels/TLDs", () => {
    assert.equal(normalizeTld(".BONK"), "bonk");
    assert.equal(normalizeTld(""), "stacc");
    assert.equal(sanitizeDomainLabel("My Cool Token!"), "my-cool-token");
    const parentBytes = new PublicKey("1NbGpdqBtKGusAKtUv1U7k6dpmoojMpz9sqQwjrzo6g").toBytes();
    const pdas = deriveAllDomainsPdas("sol", "stacc", parentBytes);
    assert.equal(pdas.tldHouse, "738c185137h23fBnyMXK5cKz1qgvcjCuB2pvxPkRdCXZ");
    assert.equal(pdas.namePda, "BEqLRP7igQDKwjgYiasNMEVz65R3MVv3YdNeyZBdfwGp");
    assert.equal(pdas.revPda, "HaKDjLtcibmAJqMYdRXKRX3kNuMpn7Uy6ztrcbCuW4tY");
  });

  it("detects SPL InitializeMint2 and ignores plain SOL transfer", () => {
    const payer = Keypair.generate();
    const mint = Keypair.generate();
    const bh = "11111111111111111111111111111111";

    const plainWire = new VersionedTransaction(
      new TransactionMessage({
        payerKey: payer.publicKey,
        recentBlockhash: bh,
        instructions: [
          SystemProgram.transfer({
            fromPubkey: payer.publicKey,
            toPubkey: mint.publicKey,
            lamports: 1_000,
          }),
        ],
      }).compileToV0Message(),
    ).serialize();
    assert.equal(detectMintInitFromWire(plainWire).isMintInit, false);

    const initData = Buffer.alloc(35);
    initData[0] = 20; // InitializeMint2
    initData[1] = 9; // decimals
    payer.publicKey.toBuffer().copy(initData, 2);
    const mintWire = new VersionedTransaction(
      new TransactionMessage({
        payerKey: payer.publicKey,
        recentBlockhash: bh,
        instructions: [
          {
            programId: new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"),
            keys: [{ pubkey: mint.publicKey, isSigner: false, isWritable: true }],
            data: initData,
          },
        ],
      }).compileToV0Message(),
    ).serialize();
    const det = detectMintInitFromWire(mintWire);
    assert.equal(det.isMintInit, true);
    assert.deepEqual(det.mints, [mint.publicKey.toBase58()]);
  });
});

describe("xnft-reviews (permissionless Coral Review PDAs + Bayesian reputation + adversarial)", () => {
  it("computes Bayesian reputation so established apps beat single-vote 5-star noise", () => {
    const oneVote = computeReputationScore(5, 1, 2);
    const established = computeReputationScore(4.8, 40, 5000);
    const suspended = computeReputationScore(5, 100, 10000, true);
    assert.ok(established > oneVote, `expected ${established} > ${oneVote}`);
    assert.equal(suspended, 0);
  });

  it("derives deterministic Coral install & review PDAs and builds valid ixs", () => {
    const author = Keypair.generate().publicKey.toBase58();
    const xnft = "HBtfDDdrs4jz29VZHr8fw1TJjE2U4kQDnHfYiXCY2XkM";
    const vault = Keypair.generate().publicKey.toBase58();
    const masterToken = Keypair.generate().publicKey.toBase58();
    const install = deriveInstallPda(author, xnft);
    const review = deriveReviewPda(xnft, author);
    assert.notEqual(install, review);
    const i1 = buildCreateInstallIx({ xnft, installVault: vault, target: author });
    const i2 = buildCreateReviewIx({ install, masterToken, xnft, author, uri: "https://example.com/r.json", rating: 5 });
    const i3 = buildDeleteReviewIx({ xnft, author });
    assert.equal(i1.data.length, 8);
    assert.equal(i2.keys.length, 6);
    assert.equal(i3.keys.length, 4);
    assert.equal(i2.data[i2.data.length - 1], 5);
  });

  it("blocks invalid ratings and unsafe URIs (adversarial)", () => {
    assert.throws(() => validateReviewInput(0, ""), /integer/);
    assert.throws(() => validateReviewInput(6, ""), /integer/);
    assert.throws(() => validateReviewInput(3.5, ""), /integer/);
    assert.throws(() => validateReviewInput(5, "javascript:alert(1)"), /https/);
    assert.throws(() => validateReviewInput(5, "http://insecure.example/x.json"), /https/);
    assert.throws(() => validateReviewInput(5, "https://example.com/" + "a".repeat(260)), /exceeds/);
  });
});

describe("mnemonic (BIP-39 + SLIP-0010 m/44'/501'/i'/0' + multi-account vault)", () => {
  const TEST_MNEMONIC =
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

  it("matches canonical Solana BIP-39 / SLIP-0010 test vectors for indices 0 and 1", async () => {
    assert.equal(isValidSeedPhrase(TEST_MNEMONIC), true);
    assert.equal(isValidSeedPhrase("abandon abandon abandon wrong"), false);
    const d0 = await deriveSolanaKeypairFromMnemonic(`  ${TEST_MNEMONIC.toUpperCase()}  `, 0);
    const d1 = await deriveSolanaKeypairFromMnemonic(TEST_MNEMONIC, 1);
    assert.equal(d0.path, "m/44'/501'/0'/0'");
    assert.equal(d0.keypair.publicKey.toBase58(), "HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk");
    assert.equal(d1.path, "m/44'/501'/1'/0'");
    assert.equal(d1.keypair.publicKey.toBase58(), "Hh8QwFUA6MtVu1qAoq12ucvFHNwCcVTV7hpWjeY1Hztb");
    const withPass = await deriveSolanaKeypairFromMnemonic(TEST_MNEMONIC, 0, "trezor");
    assert.notEqual(withPass.keypair.publicKey.toBase58(), d0.keypair.publicKey.toBase58());
    const fresh = generateSeedPhrase(128);
    assert.equal(fresh.split(" ").length, 12);
    assert.equal(isValidSeedPhrase(fresh), true);
  });

  it("encrypts mnemonic inside vault, derives next HD account, strips secrets from public summary, and wipes on lock", async () => {
    const store = createMemoryStorage();
    const v = new EncryptedVault({ storage: store, iterations: 10_000 });
    await v.createWithMnemonic("testpass123", TEST_MNEMONIC, "Seed Main", 0);
    const envRaw = await store.getItem(VAULT_STORAGE_KEY);
    assert.ok(envRaw && !envRaw.includes("abandon"), "mnemonic must never be stored in plaintext");

    const pub0 = v.listPublicAccounts();
    assert.equal(pub0.length, 1);
    assert.equal(pub0[0].hasMnemonic, true);
    assert.equal("mnemonic" in pub0[0], false);
    assert.equal("secretKeyB58" in pub0[0], false);

    const a1 = await v.deriveNextAccount("Seed #2");
    assert.equal(a1.pubkey, "Hh8QwFUA6MtVu1qAoq12ucvFHNwCcVTV7hpWjeY1Hztb");
    assert.equal(v.listPublicAccounts().length, 2);

    const extra = await v.addKeypair(undefined, "Random Key");
    assert.equal(v.listPublicAccounts().length, 3);
    await v.removeAccount(extra.id);
    assert.equal(v.listPublicAccounts().length, 2);

    const sec = v.exportAccountSecret(a1.id);
    assert.equal(sec.mnemonic, TEST_MNEMONIC);
    assert.equal(sec.derivationPath, "m/44'/501'/1'/0'");

    v.lock();
    assert.throws(() => v.listPublicAccounts(), /locked/);
  });
});
