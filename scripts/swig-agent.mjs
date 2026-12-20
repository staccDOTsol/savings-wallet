#!/usr/bin/env node
// Form Factor #3: Swig Wallet (lping) Agent CLI
// Load a scoped Swig session key (from SWIG_SESSION_KEY_FILE or --keyfile),
// inspect remaining on-chain spend caps, simulate any base64 wire tx (0x81/0x80/legacy),
// and optionally sign + execute with policy checks!
//
// Usage:
//   node --experimental-strip-types scripts/swig-agent.mjs inspect --swig <SWIG_PDA> [--rpc <URL>]
//   node --experimental-strip-types scripts/swig-agent.mjs scopes
//   node --experimental-strip-types scripts/swig-agent.mjs simulate --tx <BASE64_OR_FILE> [--swig <SWIG_PDA>] [--rpc <URL>]
//   node --experimental-strip-types scripts/swig-agent.mjs exec --tx <BASE64_OR_FILE> --keyfile <JSON_KEYPAIR> [--swig <SWIG_PDA>] [--rpc <URL>] [--send]

import fs from "node:fs";
import { Keypair } from "@solana/web3.js";
import { DEFAULT_RPC_URL, decodeBase64, encodeBase64 } from "../src/core/codec.ts";
import { APP_SCOPES } from "../src/core/app-scopes.ts";
import { fetchSwigState } from "../src/core/swig.ts";
import {
  decodeTxSummary,
  sendAndConfirmWire,
  signWireTransaction,
  simulateTx,
} from "../src/core/tx-engine.ts";

function parseArgs(argv) {
  const cmd = argv[0] ?? "help";
  const flags = {};
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        flags[k] = true;
      } else {
        flags[k] = next;
        i++;
      }
    }
  }
  return { cmd, flags };
}

function readTxBytes(input) {
  if (!input || typeof input !== "string") throw new Error("--tx <base64|path> required");
  if (fs.existsSync(input)) {
    return decodeBase64(fs.readFileSync(input, "utf8").trim());
  }
  return decodeBase64(input.trim());
}

function readKeypair(keyfile) {
  const p = keyfile || process.env.SWIG_SESSION_KEY_FILE;
  if (!p) throw new Error("--keyfile <path> or SWIG_SESSION_KEY_FILE required");
  const raw = JSON.parse(fs.readFileSync(p, "utf8"));
  if (!Array.isArray(raw) || raw.length !== 64) {
    throw new Error("Keyfile must contain a 64-byte Solana JSON secret key array");
  }
  return Keypair.fromSecretKey(Uint8Array.from(raw));
}

async function main() {
  const { cmd, flags } = parseArgs(process.argv.slice(2));
  const rpcUrl = typeof flags.rpc === "string" ? flags.rpc : DEFAULT_RPC_URL;

  if (cmd === "scopes") {
    console.log(JSON.stringify({ ok: true, count: APP_SCOPES.length, scopes: APP_SCOPES }, null, 2));
    return;
  }

  if (cmd === "inspect") {
    if (typeof flags.swig !== "string") throw new Error("--swig <SWIG_PDA> required");
    const state = await fetchSwigState(flags.swig, rpcUrl);
    console.log(JSON.stringify(state, null, 2));
    return;
  }

  if (cmd === "simulate") {
    const wire = readTxBytes(flags.tx);
    const summary = decodeTxSummary(wire);
    const sim = await simulateTx(wire, {
      rpcUrl,
      swigAddress: typeof flags.swig === "string" ? flags.swig : undefined,
    });
    console.log(
      JSON.stringify(
        {
          summary: {
            version: summary.version,
            prefixHex: summary.prefixHex,
            byteLength: summary.byteLength,
            maxByteLength: summary.maxByteLength,
            accountCount: summary.accountCount,
            feePayer: summary.feePayer,
            signerPubkeys: summary.signerPubkeys,
            programLabels: summary.programLabels,
            hasHolosolRidealong: summary.hasHolosolRidealong,
            preSignedIndexes: summary.preSignedIndexes,
          },
          simulation: {
            ...sim,
            payerDeltaLamports: sim.payerDeltaLamports?.toString() ?? null,
            swigDeltaLamports: sim.swigDeltaLamports?.toString() ?? null,
            lamportDeltas: sim.lamportDeltas.map((d) => ({
              ...d,
              beforeLamports: d.beforeLamports.toString(),
              afterLamports: d.afterLamports.toString(),
              deltaLamports: d.deltaLamports.toString(),
            })),
            tokenDeltas: sim.tokenDeltas.map((d) => ({
              ...d,
              beforeAmount: d.beforeAmount.toString(),
              afterAmount: d.afterAmount.toString(),
              deltaAmount: d.deltaAmount.toString(),
            })),
          },
        },
        null,
        2,
      ),
    );
    return;
  }

  if (cmd === "exec") {
    const kp = readKeypair(typeof flags.keyfile === "string" ? flags.keyfile : undefined);
    const wire = readTxBytes(flags.tx);
    const swigAddr = typeof flags.swig === "string" ? flags.swig : undefined;

    if (swigAddr) {
      const state = await fetchSwigState(swigAddr, rpcUrl);
      if (!state.exists) throw new Error(`Swig PDA ${swigAddr} does not exist on-chain`);
      const role = state.roles.find(
        (r) => r.signerAddress === kp.publicKey.toBase58() || r.sessionKey === kp.publicKey.toBase58(),
      );
      if (!role) {
        throw new Error(`Key ${kp.publicKey.toBase58()} is NOT an active role/session key on ${swigAddr}`);
      }
      if (role.expirationSlot && state.slot !== null && BigInt(state.slot) > BigInt(role.expirationSlot)) {
        throw new Error(`Session role #${role.id} expired at slot ${role.expirationSlot} (current ${state.slot})`);
      }
    }

    const sim = await simulateTx(wire, { rpcUrl, swigAddress: swigAddr });
    if (!sim.ok) {
      throw new Error(`Refusing to sign — simulation failed: ${sim.err ?? "unknown error"}`);
    }
    if (sim.hasUnexpectedOutflow && !flags.force) {
      throw new Error(`Refusing to sign — unexpected outflow detected: ${sim.riskWarnings.join("; ")}`);
    }

    const signed = await signWireTransaction(wire, kp);
    if (flags.send) {
      const sent = await sendAndConfirmWire(signed, rpcUrl);
      console.log(JSON.stringify({ ok: true, sent, unitsConsumed: sim.unitsConsumed }, null, 2));
    } else {
      console.log(
        JSON.stringify(
          {
            ok: true,
            dryRun: true,
            signedBase64: encodeBase64(signed),
            unitsConsumed: sim.unitsConsumed,
            riskWarnings: sim.riskWarnings,
          },
          null,
          2,
        ),
      );
    }
    return;
  }

  console.log(`Swig Wallet (lping) Agent CLI
Commands:
  scopes                                                  List verified app-scope presets
  inspect  --swig <PDA> [--rpc <URL>]                     Fetch live Swig roles, caps, allowlists, expiry
  simulate --tx <B64|FILE> [--swig <PDA>] [--rpc <URL>]   Pre-sign RPC sim (0x81/0x80/legacy) + deltas
  exec     --tx <B64|FILE> --keyfile <JSON> [--swig <PDA>] [--send] [--force]`);
}

main().catch((err) => {
  console.error("[swig-agent] ERROR:", err instanceof Error ? err.message : err);
  process.exit(1);
});
