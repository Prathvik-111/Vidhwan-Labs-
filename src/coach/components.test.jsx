import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import "./i18n.js";
import { ManifestRenderer, validateFieldDefinitions } from "./components/ManifestRenderer.jsx";
import { ErrorBanner } from "./components/ui.jsx";
import { ApiError } from "../services/apiClient.js";
import { can, PERMISSIONS } from "../shared/permissions.js";
import { getLogSink, sanitizeLogData } from "../services/observability.js";

describe("ManifestRenderer (contract §9)", () => {
  const fields = [
    { key: "branch", type: "select", required: true, label: { en: "Branch", hi: "शाखा" }, options: [{ value: "cse", label: { en: "CS", hi: "CS" } }] },
    { key: "target_role", type: "text", required: false, label: { en: "Target role", hi: "भूमिका" } },
  ];

  it("renders manifest-declared fields in the learner's language", () => {
    render(<ManifestRenderer fields={fields} values={{}} onChange={() => {}} language="hi" packDefault="en" />);
    expect(screen.getByLabelText("शाखा")).toBeInTheDocument();
    expect(screen.getByLabelText(/भूमिका/)).toBeInTheDocument();
  });

  it("fails closed on an unknown field type and reports a configuration error", () => {
    const before = getLogSink().length;
    render(<ManifestRenderer fields={[...fields, { key: "dob", type: "date_of_birth", label: { en: "DOB" } }]} values={{}} onChange={() => {}} language="en" />);
    expect(screen.queryByTestId("manifest-fields")).toBeNull();
    expect(screen.getByText("This form isn't available right now.")).toBeInTheDocument();
    expect(getLogSink().slice(before).some((entry) => entry.meta.code === "MANIFEST_CONFIGURATION_ERROR")).toBe(true);
    expect(validateFieldDefinitions([{ key: "x", type: "select" }])).toEqual(["x"]);
  });
});

describe("permission matrix (E1)", () => {
  it("encodes role-based access", () => {
    expect(can("learner", "coach.cohorts.read")).toBe(false);
    expect(can("coach", "coach.cohorts.read")).toBe(true);
    expect(can("coach", "admin.console")).toBe(false);
    expect(can("tenant_admin", "admin.usage.read")).toBe(true);
    expect(can("tenant_admin", "admin.packs.lifecycle")).toBe(false);
    expect(can("platform_admin", "admin.tenants.status")).toBe(true);
    expect(can(null, "learner.self")).toBe(false);
    expect(Object.values(PERMISSIONS).every((roles) => !roles.includes("guest"))).toBe(true);
  });
});

describe("error states (contract §6)", () => {
  it("renders by error code, shows the request id and disables retry during Retry-After", () => {
    vi.useFakeTimers();
    const onRetry = vi.fn();
    render(<ErrorBanner error={new ApiError({ status: 429, code: "RATE_LIMITED", requestId: "req-abc-123", retryAfter: 30, message: "server text must not be shown" })} onRetry={onRetry} />);
    expect(screen.getByText("You've reached the limit for now.")).toBeInTheDocument();
    expect(screen.queryByText("server text must not be shown")).toBeNull();
    expect(screen.getByText(/req-abc-123/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeDisabled();
    vi.useRealTimers();
  });

  it("offline errors read as a connection problem that lost nothing", () => {
    render(<ErrorBanner error={new ApiError({ status: 0, code: "NETWORK_ERROR" })} />);
    expect(screen.getByText(/nothing was lost/)).toBeInTheDocument();
  });
});

describe("privacy-safe logging (contract §10)", () => {
  it("redacts credentials, free text, answers, source code and file names", () => {
    const redacted = sanitizeLogData({ route: "/app", password: "x", Authorization: "Bearer t", answer: "b", source: "print(1)", fileName: "cv.pdf", message: "hi", requestId: "r1", nested: { token: "t", code: "RATE_LIMITED" } });
    expect(redacted).toEqual({ route: "/app", password: "[REDACTED]", Authorization: "[REDACTED]", answer: "[REDACTED]", source: "[REDACTED]", fileName: "[REDACTED]", message: "[REDACTED]", requestId: "r1", nested: { token: "[REDACTED]", code: "RATE_LIMITED" } });
  });
});
