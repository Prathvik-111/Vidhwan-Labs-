// Brevo transactional email over HTTPS (https://developers.brevo.com/reference/sendtransacemail).
// Used where outbound SMTP ports are blocked (for example Render's free web services). Same interface as the
// Nodemailer transport the server uses: sendMail(), verify(), close().

const API = "https://api.brevo.com/v3";

/** "Vidhwan Labs <no-reply@example.com>" -> { name, email }; a bare address is accepted too. */
export function parseFrom(from) {
  const match = /^\s*(?:"?([^"<]*?)"?\s*)?<([^<>\s]+@[^<>\s]+)>\s*$/.exec(from);
  if (match) return { name: (match[1] ?? "").trim() || undefined, email: match[2] };
  if (/^[^\s<>"]+@[^\s<>"]+$/.test(from.trim())) return { email: from.trim() };
  throw new Error("MAIL_FROM must be an address or \"Name <address>\"");
}

class BrevoError extends Error {
  constructor(status, code, reason) {
    super(`brevo_${status}`);
    this.responseCode = status;   // logged by the server, like an SMTP response code
    this.code = code;
    // Brevo's own explanation (e.g. "Key not found", "unrecognised IP address"); it never contains the key.
    this.reason = typeof reason === "string" ? reason.slice(0, 200) : undefined;
  }
}

export function createBrevoTransport({ apiKey, timeoutMs = 15_000, fetchImpl = globalThis.fetch }) {
  const call = async (path, init = {}) => {
    const response = await fetchImpl(`${API}${path}`, {
      ...init,
      headers: { accept: "application/json", "content-type": "application/json", "api-key": apiKey, ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(timeoutMs),
    });
    let body = null;
    try { body = await response.json(); } catch { body = null; }
    if (!response.ok) throw new BrevoError(response.status, body?.code ?? "error", body?.message);
    return body;
  };

  return {
    async sendMail({ from, to, subject, text, html }) {
      const body = await call("/smtp/email", {
        method: "POST",
        body: JSON.stringify({ sender: parseFrom(from), to: [{ email: to }], subject, textContent: text, htmlContent: html }),
      });
      return { messageId: body?.messageId ?? null };
    },
    async verify() {
      await call("/account");      // a wrong or revoked key fails here, at boot, not on the first email
      return true;
    },
    close() {},
  };
}
