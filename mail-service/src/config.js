// All settings come from the environment. Fail at boot, not on the first email.

const PLACEHOLDER = /^(replace-with|change-me|your-)/i;

function bool(value, fallback) {
  if (value === undefined || value === "") return fallback;
  return ["1", "true", "yes", "on"].includes(String(value).toLowerCase());
}

function int(value, fallback, name) {
  if (value === undefined || value === "") return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} must be a positive integer`);
  return n;
}

export function loadConfig(env = process.env) {
  const secret = env.MAIL_SERVICE_SECRET ?? "";
  if (secret.length < 32 || PLACEHOLDER.test(secret)) {
    throw new Error("MAIL_SERVICE_SECRET must be at least 32 random characters (and match the backend's value)");
  }
  const transport = (env.MAIL_TRANSPORT || "smtp").toLowerCase();
  if (!["smtp", "brevo"].includes(transport)) throw new Error("MAIL_TRANSPORT must be smtp or brevo");
  const brevoKey = (env.BREVO_API_KEY ?? "").trim();   // pasted keys often carry a stray space or newline
  if (transport === "brevo" && (brevoKey.length < 20 || PLACEHOLDER.test(brevoKey))) {
    throw new Error("BREVO_API_KEY is required when MAIL_TRANSPORT=brevo");
  }
  const smtpHost = env.SMTP_HOST ?? "";
  if (transport === "smtp" && !smtpHost) throw new Error("SMTP_HOST is required");
  const from = env.MAIL_FROM ?? "";
  if (!from) throw new Error("MAIL_FROM is required, e.g. \"Vidhwan Labs <no-reply@yourdomain.com>\"");
  const smtpPort = int(env.SMTP_PORT, 587, "SMTP_PORT");

  const linkOrigins = (env.MAIL_LINK_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  for (const origin of linkOrigins) {
    const url = new URL(origin);
    if (url.origin !== origin) throw new Error(`MAIL_LINK_ORIGINS entry must be a bare origin: ${origin}`);
  }

  return {
    host: env.HOST || "0.0.0.0",
    port: int(env.PORT, 8025, "PORT"),
    secret,
    from,
    brandName: env.MAIL_BRAND_NAME || "Vidhwan Labs",
    // Links inside emails must point at one of these origins. Empty = any https origin.
    linkOrigins,
    // "smtp" (Nodemailer) or "brevo" (HTTPS API, for hosts that block SMTP ports)
    transport,
    brevo: transport === "brevo" ? { apiKey: brevoKey } : null,
    smtp: {
      host: smtpHost,
      port: smtpPort,
      // 465 = implicit TLS. 587/25 = STARTTLS, which Nodemailer upgrades to automatically;
      // SMTP_REQUIRE_TLS makes the upgrade mandatory instead of opportunistic.
      secure: bool(env.SMTP_SECURE, smtpPort === 465),
      requireTLS: bool(env.SMTP_REQUIRE_TLS, true),
      auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS ?? "" } : undefined,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
      pool: true,
      maxConnections: int(env.SMTP_MAX_CONNECTIONS, 3, "SMTP_MAX_CONNECTIONS"),
    },
  };
}
