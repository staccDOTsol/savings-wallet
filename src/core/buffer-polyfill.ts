// Browser Buffer polyfill required by @solana/web3.js and @swig-wallet/classic in MV3/PWA contexts.
// Must be imported as the very first statement in every browser entrypoint.
import { Buffer } from "buffer";

const g = globalThis as unknown as { Buffer?: typeof Buffer };
if (typeof g.Buffer === "undefined") {
  g.Buffer = Buffer;
}
