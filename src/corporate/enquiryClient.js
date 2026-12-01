// Narrowly scoped public enquiry API (contract §1 product boundary). The corporate site never
// calls the coaching API or shares its database. Routing emails are never in page source.
import { normalizeWhitespace, validateEmail, validateFreeText, validatePhone } from "../shared/validation.js";

const ENDPOINT = (import.meta.env.VITE_ENQUIRY_API_URL ?? "").trim();

export class EnquiryError extends Error {
  constructor(code, fieldErrors = {}) {
    super(code);
    this.code = code;
    this.fieldErrors = fieldErrors;
  }
}

export function validateEnquiry(values) {
  const errors = {};
  if (validateFreeText(values.name, { max: 100 })) errors.name = "Please tell us your name.";
  const emailError = validateEmail(values.email);
  if (emailError) errors.email = emailError === "required" ? "Please enter your email address." : "Enter an email address like name@example.com.";
  if (validatePhone(values.phone)) errors.phone = "Use digits, spaces, + or - (for example +91 98765 43210).";
  if (values.organisation && values.organisation.length > 150) errors.organisation = "Please shorten this to 150 characters.";
  if (!values.enquiryType) errors.enquiryType = "Choose what you'd like to talk about.";
  const messageError = validateFreeText(values.message, { min: 10, max: 2000 });
  if (messageError) errors.message = messageError === "too_long" ? "Please keep your message under 2,000 characters." : "Please write at least 10 characters.";
  if (!values.privacyAccepted) errors.privacyAccepted = "Please confirm you've read the privacy policy.";
  return errors;
}

export async function submitEnquiry(values) {
  const payload = {
    name: normalizeWhitespace(values.name),
    email: values.email.trim(),
    phone: values.phone?.trim() || null,
    organisation: values.organisation?.trim() || null,
    enquiryType: values.enquiryType,
    message: values.message.trim(),
    privacyAccepted: values.privacyAccepted === true,
    website: values.website || "", // honeypot
  };
  if (!ENDPOINT) {
    // Local stand-in for development: same neutral contract, nothing is stored or sent.
    await new Promise((resolve) => setTimeout(resolve, 450));
    const errors = validateEnquiry(values);
    if (Object.keys(errors).length) throw new EnquiryError("VALIDATION_ERROR", errors);
    return { status: "received", simulated: true };
  }
  let response;
  try {
    response = await fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", "X-Request-Id": `web-${crypto.randomUUID?.() ?? Date.now()}`, "Idempotency-Key": values.idempotencyKey },
      body: JSON.stringify(payload),
      credentials: "omit",
    });
  } catch {
    throw new EnquiryError("NETWORK_ERROR");
  }
  if (response.status === 202 || response.status === 201) return { status: "received" };
  if (response.status === 422 || response.status === 400) {
    const body = await response.json().catch(() => ({}));
    throw new EnquiryError("VALIDATION_ERROR", body?.error?.fieldErrors ?? {});
  }
  if (response.status === 429) return { status: "received" }; // neutral: never teach bots about limits
  throw new EnquiryError("SERVER_ERROR");
}
