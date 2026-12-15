import { describe, expect, it } from "vitest";
import { createTipRequestSchema, tipQuoteRequestSchema } from "./contracts";

describe("anonymous tip request validation", () => {
  it("preserves trimmed identity and idempotency keys with integer cents", () => {
    expect(createTipRequestSchema.parse({ endpointToken: " actual-token ", grossGratuityCents: 1250, idempotencyKey: " repeat-safe-key " })).toEqual({ endpointToken: "actual-token", grossGratuityCents: 1250, idempotencyKey: "repeat-safe-key" });
  });
  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, "1250", null])("rejects invalid monetary input %s", (grossGratuityCents) => {
    expect(tipQuoteRequestSchema.safeParse({ endpointToken: "actual-token", grossGratuityCents }).success).toBe(false);
  });
  it("rejects absent identity and short idempotency keys", () => {
    expect(tipQuoteRequestSchema.safeParse({ endpointToken: " ", grossGratuityCents: 100 }).success).toBe(false);
    expect(createTipRequestSchema.safeParse({ endpointToken: "actual-token", grossGratuityCents: 100, idempotencyKey: "short" }).success).toBe(false);
  });
});
