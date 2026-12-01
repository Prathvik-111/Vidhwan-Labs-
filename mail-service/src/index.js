import nodemailer from "nodemailer";
import { createBrevoTransport } from "./brevo.js";
import { loadConfig } from "./config.js";
import { createMailServer } from "./server.js";

const config = loadConfig();
const transport = config.transport === "brevo" ? createBrevoTransport(config.brevo) : nodemailer.createTransport(config.smtp);

// Check credentials at boot so a bad password/key shows up in the deploy logs, not as silently missing emails.
// Not fatal: the provider may be briefly unreachable while the stack starts.
transport.verify().then(
  () => console.log(JSON.stringify({ level: "info", event: "smtp_ready", transport: config.transport, host: config.transport === "brevo" ? "api.brevo.com" : config.smtp.host })),
  (error) => console.error(JSON.stringify({ level: "error", event: "smtp_verify_failed", transport: config.transport, code: error?.responseCode ?? error?.code ?? "unknown", reason: error?.reason })),
);

const server = createMailServer({ config, transport });
server.listen(config.port, config.host, () => {
  console.log(JSON.stringify({ level: "info", event: "listening", host: config.host, port: config.port }));
});

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    server.close(() => { transport.close(); process.exit(0); });
    setTimeout(() => process.exit(1), 10_000).unref();
  });
}
