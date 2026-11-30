import nodemailer from "nodemailer";
import { loadConfig } from "./config.js";
import { createMailServer } from "./server.js";

const config = loadConfig();
const transport = nodemailer.createTransport(config.smtp);

// Check SMTP credentials at boot so a bad password shows up in the deploy logs, not as silently missing emails.
// Not fatal: the SMTP server may be briefly unreachable while the stack starts.
transport.verify().then(
  () => console.log(JSON.stringify({ level: "info", event: "smtp_ready", host: config.smtp.host, port: config.smtp.port })),
  (error) => console.error(JSON.stringify({ level: "error", event: "smtp_verify_failed", code: error?.responseCode ?? error?.code ?? "unknown" })),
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
