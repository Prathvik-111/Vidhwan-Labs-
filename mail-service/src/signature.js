// Request authentication between the backend and this service.
//
//   X-Mail-Timestamp: <unix seconds>
//   X-Mail-Signature: hex(HMAC-SHA256(secret, "<timestamp>.<raw body>"))
//
// The timestamp window stops a captured request from being replayed later, and the signature
// covers the exact bytes received, so the body cannot be altered in transit.
import { createHmac, timingSafeEqual } from "node:crypto";

export const MAX_SKEW_SECONDS = 300;

export function sign(secret, timestamp, rawBody) {
  return createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
}

export function verify(secret, headers, rawBody, nowSeconds = Math.floor(Date.now() / 1000)) {
  const timestamp = headers["x-mail-timestamp"];
  const signature = headers["x-mail-signature"];
  if (typeof timestamp !== "string" || typeof signature !== "string") return false;
  if (!/^\d{1,12}$/.test(timestamp) || !/^[0-9a-f]{64}$/.test(signature)) return false;
  if (Math.abs(nowSeconds - Number(timestamp)) > MAX_SKEW_SECONDS) return false;
  const expected = Buffer.from(sign(secret, timestamp, rawBody), "hex");
  return timingSafeEqual(expected, Buffer.from(signature, "hex"));
}
