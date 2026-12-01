import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ArrowDownRight, ArrowRight, Check, Send } from "lucide-react";
import { ENQUIRY_TYPES, company } from "./content.js";
import { submitEnquiry, validateEnquiry } from "./enquiryClient.js";
import { trackCorporateEvent } from "./analytics.js";
import { uuid } from "../shared/validation.js";

const DRAFT_KEY = "vidhwan-enquiry-draft"; // safe draft only: no consent state, no honeypot
const EMPTY = { name: "", email: "", phone: "", organisation: "", enquiryType: "", message: "", privacyAccepted: false, website: "" };
const LABELS = { name: "Full name", email: "Email address", phone: "Phone number", organisation: "Organisation / institution", enquiryType: "Enquiry type", message: "Message", privacyAccepted: "Privacy policy" };

function readDraft() {
  try { return JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? "null"); } catch { return null; }
}

/** Contact form per blueprint §8 and contract §5/§8: success only after API acceptance. */
export function EnquiryForm() {
  const [params] = useSearchParams();
  const [values, setValues] = useState(() => ({ ...EMPTY, ...(readDraft() ?? {}), enquiryType: params.get("type") ?? readDraft()?.enquiryType ?? "", privacyAccepted: false, website: "" }));
  const [errors, setErrors] = useState({});
  const [state, setState] = useState("idle"); // idle | sending | sent | failed
  const summaryRef = useRef(null);
  const key = useMemo(() => `enq-${uuid()}`, []);

  useEffect(() => {
    if (state === "sent") return;
    const { privacyAccepted: _p, website: _w, ...draft } = values;
    try { sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft)); } catch { /* ignore */ }
  }, [values, state]);

  const set = (name) => (event) => setValues((current) => ({ ...current, [name]: event.target.type === "checkbox" ? event.target.checked : event.target.value }));
  const submit = async (event) => {
    event.preventDefault();
    if (state === "sending") return;
    const found = validateEnquiry(values);
    setErrors(found);
    if (Object.keys(found).length) { requestAnimationFrame(() => summaryRef.current?.focus()); return; }
    setState("sending");
    try {
      await submitEnquiry({ ...values, idempotencyKey: key });
      trackCorporateEvent("enquiry_submit_success", { enquiry_type: values.enquiryType });
      try { sessionStorage.removeItem(DRAFT_KEY); } catch { /* ignore */ }
      setValues(EMPTY); // clear only after accepted response
      setState("sent");
    } catch (error) {
      if (error.code === "VALIDATION_ERROR") { setErrors(error.fieldErrors); setState("idle"); requestAnimationFrame(() => summaryRef.current?.focus()); }
      else setState("failed");
    }
  };

  if (state === "sent") {
    return (
      <div className="form-success" role="status">
        <div className="success-icon"><Check size={24} aria-hidden="true" /></div>
        <p className="eyebrow">MESSAGE RECEIVED</p>
        <h3>Thanks for reaching out.</h3>
        <p>We’ve received your enquiry and will get back to you.{company.confirmedDetails.businessEmail ? ` You can also write to ${company.confirmedDetails.businessEmail}.` : ""}</p>
        <button type="button" onClick={() => setState("idle")}>Send another message <ArrowRight size={15} aria-hidden="true" /></button>
      </div>
    );
  }

  const errorEntries = Object.entries(errors).filter(([, value]) => value);
  const field = (name) => ({ id: `enq-${name}`, name, "aria-invalid": errors[name] ? true : undefined, "aria-describedby": errors[name] ? `enq-${name}-error` : undefined });
  const error = (name) => errors[name] && <span className="enquiry-error" id={`enq-${name}-error`}>{typeof errors[name] === "string" && errors[name].includes(" ") ? errors[name] : "Please check this field."}</span>;
  return (
    <form className="contact-form" onSubmit={submit} noValidate>
      <div className="form-heading"><span>LET’S TALK</span><span>WE’LL TAKE IT FROM HERE <ArrowDownRight size={13} aria-hidden="true" /></span></div>
      {errorEntries.length > 0 && (
        <div className="enquiry-summary" role="alert" tabIndex={-1} ref={summaryRef}>
          <strong>Please check {errorEntries.length} field{errorEntries.length > 1 ? "s" : ""}:</strong>
          <ul>{errorEntries.map(([name]) => <li key={name}><a href={`#enq-${name}`}>{LABELS[name] ?? name}</a></li>)}</ul>
        </div>
      )}
      {state === "failed" && <div className="enquiry-summary" role="alert">We couldn’t send your message just now. Your details are still here — please try again.</div>}
      <label htmlFor="enq-name">Full name<input {...field("name")} type="text" value={values.name} onChange={set("name")} placeholder="How should we address you?" autoComplete="name" maxLength={100} />{error("name")}</label>
      <div className="form-row">
        <label htmlFor="enq-email">Email address<input {...field("email")} type="email" inputMode="email" value={values.email} onChange={set("email")} placeholder="you@company.com" autoComplete="email" maxLength={254} />{error("email")}</label>
        <label htmlFor="enq-phone">Phone number <span className="optional">(optional)</span><input {...field("phone")} type="tel" inputMode="tel" value={values.phone} onChange={set("phone")} placeholder="+91 …" autoComplete="tel" maxLength={20} />{error("phone")}</label>
      </div>
      <label htmlFor="enq-organisation">Organisation / institution <span className="optional">(optional)</span><input {...field("organisation")} type="text" value={values.organisation} onChange={set("organisation")} placeholder="Where do you study or work?" autoComplete="organization" maxLength={150} />{error("organisation")}</label>
      <label htmlFor="enq-enquiryType">Enquiry type
        <select {...field("enquiryType")} value={values.enquiryType} onChange={set("enquiryType")}>
          <option value="" disabled>Select an enquiry type</option>
          {ENQUIRY_TYPES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>{error("enquiryType")}
      </label>
      <label htmlFor="enq-message">Your message<textarea {...field("message")} rows="4" value={values.message} onChange={set("message")} placeholder="A little about what you have in mind..." maxLength={2000} /><span className="enquiry-count" aria-live="polite">{values.message.length} / 2000</span>{error("message")}</label>
      <div className="enquiry-honeypot" aria-hidden="true"><label htmlFor="enq-website">Website<input id="enq-website" name="website" type="text" tabIndex={-1} autoComplete="off" value={values.website} onChange={set("website")} /></label></div>
      <label className="enquiry-consent" htmlFor="enq-privacyAccepted">
        <input {...field("privacyAccepted")} type="checkbox" checked={values.privacyAccepted} onChange={set("privacyAccepted")} />
        <span>I have read the <a href="/privacy" target="_blank" rel="noreferrer">privacy policy</a> and agree that Vidhwan may use these details to reply to my enquiry.</span>
      </label>
      {error("privacyAccepted")}
      <div className="form-submit-row"><span>By sending this, you’re starting a conversation with us.</span><button type="submit" disabled={state === "sending"} aria-busy={state === "sending"}>{state === "sending" ? "Sending…" : "Send message"} <Send size={15} aria-hidden="true" /></button></div>
    </form>
  );
}
