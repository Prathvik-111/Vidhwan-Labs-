import { describe, expect, it } from "vitest";
import { formatDate, formatDateTime } from "./date.js";

describe("localized date formatting", () => {
  it("uses Indian day-month-year order for English dates", () => {
    expect(formatDate("2026-12-15", "en")).toBe("15 Dec 2026");
  });

  it("does not shift date-only values across time zones", () => {
    expect(formatDate("2026-01-03", "en", { day: "2-digit", month: "short" })).toBe("03 Jan");
  });

  it("formats date-times for the selected Indian language locale", () => {
    expect(formatDateTime("2026-12-15T10:30:00Z", "hi")).toContain("2026");
  });
});
