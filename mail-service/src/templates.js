// Email templates. Each template validates its own input; every value is HTML-escaped and every
// link must be an https URL on an allowed origin, so a caller cannot inject markup or a phishing link.

export class TemplateError extends Error {
  constructor(field, reason) {
    super(`${field}: ${reason}`);
    this.field = field;
    this.reason = reason;
  }
}

const escapeHtml = (value) => String(value)
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");

function requireLink(data, field, ctx) {
  const value = data[field];
  if (typeof value !== "string" || value.length > 2048) throw new TemplateError(field, "required");
  let url;
  try { url = new URL(value); } catch { throw new TemplateError(field, "invalid_url"); }
  const localDev = url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
  if (url.protocol !== "https:" && !localDev) throw new TemplateError(field, "must_be_https");
  if (ctx.linkOrigins.length && !ctx.linkOrigins.includes(url.origin)) throw new TemplateError(field, "origin_not_allowed");
  return url.toString();
}

function requireMinutes(data, field) {
  const value = data[field];
  if (!Number.isInteger(value) || value < 1 || value > 60 * 24 * 7) throw new TemplateError(field, "invalid");
  return value;
}

function optionalText(data, field, max) {
  const value = data[field];
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") throw new TemplateError(field, "invalid");
  // Collapse whitespace/control characters: these values end up in a single line of the email.
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point
  return value.replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim().slice(0, max);
}

function duration(minutes) {
  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return hours === 1 ? "1 hour" : `${hours} hours`;
  }
  return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}

// ---------------------------------------------------------------- layout

function layout(ctx, { heading, paragraphs, button, code, footer }) {
  const brand = escapeHtml(ctx.brandName);
  const body = paragraphs.map((p) => `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#334155">${p}</p>`).join("");
  const codeBlock = code
    ? `<p style="margin:8px 0 24px;font-size:32px;font-weight:700;letter-spacing:8px;font-family:Menlo,Consolas,monospace;color:#0f172a">${escapeHtml(code)}</p>`
    : "";
  const buttonBlock = button
    ? `<p style="margin:8px 0 24px"><a href="${escapeHtml(button.href)}" style="display:inline-block;background:#1d4ed8;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 22px;border-radius:8px">${escapeHtml(button.label)}</a></p>
<p style="margin:0 0 16px;font-size:13px;line-height:1.6;color:#64748b">If the button doesn't work, copy this link into your browser:<br><a href="${escapeHtml(button.href)}" style="color:#1d4ed8;word-break:break-all">${escapeHtml(button.href)}</a></p>`
    : "";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(heading)}</title></head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:32px 16px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:12px;padding:32px">
<tr><td>
<p style="margin:0 0 24px;font-size:14px;font-weight:700;letter-spacing:1px;color:#1d4ed8;text-transform:uppercase">${brand}</p>
<h1 style="margin:0 0 16px;font-size:22px;line-height:1.3;color:#0f172a">${escapeHtml(heading)}</h1>
${body}${codeBlock}${buttonBlock}
<p style="margin:24px 0 0;padding-top:16px;border-top:1px solid #e2e8f0;font-size:12px;line-height:1.6;color:#94a3b8">${footer}</p>
</td></tr></table>
</td></tr></table>
</body></html>`;
}

const IGNORE_FOOTER = "If you didn't request this, you can ignore this email. Your account stays as it is.";

// ---------------------------------------------------------------- templates

const TEMPLATES = {
  verify_email(data, ctx) {
    const link = requireLink(data, "link", ctx);
    const expires = duration(requireMinutes(data, "expiresMinutes"));
    return {
      subject: `Confirm your email for ${ctx.brandName}`,
      text: `Confirm your email address\n\nThanks for signing up. Open this link to confirm your email and finish creating your account:\n\n${link}\n\nThe link expires in ${expires}.\n\n${IGNORE_FOOTER}\n`,
      html: layout(ctx, {
        heading: "Confirm your email address",
        paragraphs: [
          "Thanks for signing up. Confirm your email to finish creating your account.",
          `This link expires in ${escapeHtml(expires)}.`,
        ],
        button: { href: link, label: "Confirm email" },
        footer: IGNORE_FOOTER,
      }),
    };
  },

  password_reset(data, ctx) {
    const link = requireLink(data, "link", ctx);
    const expires = duration(requireMinutes(data, "expiresMinutes"));
    const footer = "If you didn't ask to reset your password, ignore this email. Your password won't change.";
    return {
      subject: `Reset your ${ctx.brandName} password`,
      text: `Reset your password\n\nSomeone (hopefully you) asked to reset the password for this account. Open this link to choose a new one:\n\n${link}\n\nThe link expires in ${expires} and can be used once. Resetting signs you out on every device.\n\n${footer}\n`,
      html: layout(ctx, {
        heading: "Reset your password",
        paragraphs: [
          "Someone (hopefully you) asked to reset the password for this account.",
          `The link expires in ${escapeHtml(expires)} and works once. Resetting your password signs you out on every device.`,
        ],
        button: { href: link, label: "Choose a new password" },
        footer,
      }),
    };
  },

  invite(data, ctx) {
    const link = requireLink(data, "link", ctx);
    const organisation = typeof data.organisation === "string" ? data.organisation.trim() : "";
    if (!organisation || organisation.length > 120 || /[\r\n]/.test(organisation)) throw new TemplateError("organisation", "invalid");
    const roles = { learner: "a learner", coach: "a coach", tenant_admin: "an administrator" };
    const role = roles[data.role];
    if (!role) throw new TemplateError("role", "invalid");
    const days = data.expiresDays;
    if (!Number.isInteger(days) || days < 1 || days > 30) throw new TemplateError("expiresDays", "invalid");
    const expires = days === 1 ? "1 day" : `${days} days`;
    const footer = "If you weren't expecting this invitation, you can ignore this email. Nothing happens unless you open the link.";
    return {
      subject: `${organisation} invited you to ${ctx.brandName}`,
      text: `You're invited\n\n${organisation} invited you to join ${ctx.brandName} as ${role}. Open this link to accept (sign in or create an account with this email address):\n\n${link}\n\nThe invitation expires in ${expires}.\n\n${footer}\n`,
      html: layout(ctx, {
        heading: "You're invited",
        paragraphs: [
          `${escapeHtml(organisation)} invited you to join ${escapeHtml(ctx.brandName)} as ${role}.`,
          `Sign in or create an account with this email address to accept. The invitation expires in ${escapeHtml(expires)}.`,
        ],
        button: { href: link, label: "Accept invitation" },
        footer,
      }),
    };
  },

  login_otp(data, ctx) {
    const code = data.code;
    if (typeof code !== "string" || !/^\d{6}$/.test(code)) throw new TemplateError("code", "invalid");
    const expires = duration(requireMinutes(data, "expiresMinutes"));
    const footer = "Never share this code. Our team will never ask you for it. If you didn't try to sign in, you can ignore this email.";
    return {
      // The code is deliberately NOT in the subject: subjects show up on lock screens and in notifications.
      subject: `Your ${ctx.brandName} sign-in code`,
      text: `Your sign-in code is: ${code}\n\nIt expires in ${expires} and can be used once.\n\n${footer}\n`,
      html: layout(ctx, {
        heading: "Your sign-in code",
        paragraphs: ["Enter this code on the sign-in page:"],
        code,
        footer: `This code expires in ${escapeHtml(expires)} and works once. ${footer}`,
      }),
    };
  },

  login_alert(data, ctx) {
    const when = data.time;
    if (typeof when !== "string" || Number.isNaN(Date.parse(when))) throw new TemplateError("time", "invalid");
    const device = optionalText(data, "device", 120) ?? "an unrecognised browser";
    const method = data.method === "otp" ? "an email sign-in code" : "your password";
    const resetLink = requireLink(data, "resetLink", ctx);
    const formatted = new Date(when).toUTCString();
    return {
      subject: `New sign-in to your ${ctx.brandName} account`,
      text: `New sign-in to your account\n\nYour account was just signed in to from a browser we haven't seen before.\n\nWhen: ${formatted}\nDevice: ${device}\nMethod: ${method}\n\nIf this was you, there's nothing to do.\n\nIf it wasn't you, reset your password now. Resetting signs out every device:\n${resetLink}\n`,
      html: layout(ctx, {
        heading: "New sign-in to your account",
        paragraphs: [
          "Your account was just signed in to from a browser we haven't seen before.",
          `<strong>When:</strong> ${escapeHtml(formatted)}<br><strong>Device:</strong> ${escapeHtml(device)}<br><strong>Method:</strong> ${escapeHtml(method)}`,
          "If this was you, there's nothing to do. If it wasn't, reset your password now. Resetting signs out every device.",
        ],
        button: { href: resetLink, label: "Reset my password" },
        footer: "You're getting this security notice because a new device signed in to your account.",
      }),
    };
  },

  corporate_enquiry(data, ctx) {
    const name = optionalText(data, "name", 120);
    const email = optionalText(data, "email", 254);
    const phone = optionalText(data, "phone", 40);
    const organisation = optionalText(data, "organisation", 200) ?? "Not provided";
    const enquiryType = optionalText(data, "enquiryType", 100) ?? "general";
    const message = optionalText(data, "message", 2000);
    if (!name || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !message) {
      throw new TemplateError("data", "invalid");
    }
    return {
      subject: `New website enquiry for ${ctx.brandName}`,
      text: `New website enquiry\n\nName: ${name}\nEmail: ${email}\nPhone: ${phone ?? "Not provided"}\nOrganisation: ${organisation}\nEnquiry type: ${enquiryType}\n\nMessage:\n${message}\n`,
      html: layout(ctx, {
        heading: "New website enquiry",
        paragraphs: [
          `<strong>Name:</strong> ${escapeHtml(name)}<br><strong>Email:</strong> ${escapeHtml(email)}<br><strong>Phone:</strong> ${escapeHtml(phone ?? "Not provided")}<br><strong>Organisation:</strong> ${escapeHtml(organisation)}<br><strong>Enquiry type:</strong> ${escapeHtml(enquiryType)}`,
          `<strong>Message:</strong><br>${escapeHtml(message).replaceAll("\n", "<br>")}`,
        ],
        footer: "This enquiry was submitted through the Vidhwan website. Reply directly to the sender's email address.",
      }),
    };
  },
};

export const TEMPLATE_NAMES = Object.freeze(Object.keys(TEMPLATES));

export function render(name, data, ctx) {
  const template = Object.hasOwn(TEMPLATES, name) ? TEMPLATES[name] : null;
  if (!template) throw new TemplateError("template", "unknown");
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new TemplateError("data", "invalid");
  return template(data, ctx);
}
