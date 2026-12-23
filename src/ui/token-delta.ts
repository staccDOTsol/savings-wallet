import { canSliceToken } from "../core/auto-save.ts";
import type { TokenDelta } from "../core/tx-engine.ts";
import { KNOWN_TOKENS, shortAddr } from "./constants.ts";
import type { SimDelta } from "./types.ts";

export function mapTokenDelta(td: TokenDelta): SimDelta {
  const known = KNOWN_TOKENS[td.mint];
  const decimals = td.decimals ?? known?.decimals;
  return {
    label: known?.symbol ?? shortAddr(td.mint, 4, 3),
    symbol: known?.symbol ?? (td.program === "token22" ? "T22" : "SPL"),
    mint: td.mint,
    deltaAtomic: td.deltaAmount.toString(),
    decimals,
    deltaUi: Number(td.deltaAmount) / 10 ** (decimals ?? 0),
  };
}

export function isSliceableFungible(d: SimDelta): boolean {
  if (d.label === "NFT" || d.symbol === "NFT") return false;
  if (!d.mint) return d.symbol === "SOL";
  return d.deltaAtomic !== undefined && canSliceToken(BigInt(d.deltaAtomic), d.decimals);
}
