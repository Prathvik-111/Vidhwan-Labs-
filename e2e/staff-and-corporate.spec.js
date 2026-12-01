import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { login, watchErrors } from "./helpers.js";

test.describe("coach and admin", () => {
  test("coach sees only the assigned cohort, flags with rule, and exports CSV server-side", async ({ page }) => {
    await login(page, "coach@demo.test");
    await expect(page).toHaveURL(/\/app\/coach/);
    const cohortSelect = page.getByLabel("Cohort");
    await expect(cohortSelect.locator("option")).toHaveCount(1);
    await expect(cohortSelect).toHaveText(/Batch A/);
    await expect(page.getByText(/Flag rule:/)).toBeVisible();
    await expect(page.getByText("No rankings or leaderboards are shown.")).toBeVisible();
    await page.getByRole("button", { name: "Request CSV export" }).click();
    await expect(page.getByRole("link", { name: /Download cohort-/ })).toBeVisible();
  });

  test("platform admin usage console shows budgets, cache rate and projections", async ({ page }) => {
    await login(page, "platform@demo.test");
    await page.goto("/app/admin/usage");
    await expect(page.getByRole("heading", { name: "AI usage" })).toBeVisible();
    await expect(page.getByText("Cache hit rate").first()).toBeVisible();
    await expect(page.getByText(/100 active learners ≈/)).toBeVisible();
    await page.goto("/app/admin/audit");
    await expect(page.getByRole("heading", { name: "Audit log" })).toBeVisible();
    await expect(page.locator("table tbody tr").first()).toBeVisible();
  });

  test("tenant admin sees only their own organisation", async ({ page }) => {
    await login(page, "admin@demo.test");
    await page.goto("/app/admin/tenants");
    await expect(page.locator("table tbody tr")).toHaveCount(1);
    await expect(page.getByText("You see your own organisation only.")).toBeVisible();
  });
});

test.describe("corporate site", () => {
  test("home renders blueprint content, unique H1 and SEO tags @mobile", async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto("/");
    await expect(page.locator("h1")).toHaveCount(1);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", /\/$/);
    await expect(page.locator('meta[property="og:title"]')).toHaveAttribute("content", /Vidhwan/);
    await expect(page.getByText("Vidhwan Labs – An innovation brand of Vidhwan Techno Solution.")).toBeVisible();
    const scroll = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(scroll).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
  });

  test("analytics stay off until consent", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("region", { name: "Cookie and analytics choice" })).toBeVisible();
    expect(await page.evaluate(() => typeof window.gtag)).toBe("undefined");
    await page.getByRole("button", { name: "No thanks" }).click();
    await expect(page.getByRole("region", { name: "Cookie and analytics choice" })).toHaveCount(0);
  });

  test("contact form validates, keeps the draft, and confirms only after acceptance", async ({ page }) => {
    await page.goto("/contact");
    await page.getByRole("button", { name: "No thanks" }).click();
    await page.getByRole("button", { name: /Send message/ }).click();
    await expect(page.getByText(/Please check \d fields/)).toBeVisible();
    await page.getByLabel("Full name").fill("Test Person");
    await page.getByLabel("Email address").fill("person@example.com");
    await page.getByLabel("Enquiry type").selectOption("partnership");
    await page.getByLabel("Your message").fill("We'd like to discuss an AI workshop for our students.");
    await page.getByLabel(/I have read the privacy policy/).check();
    await page.getByRole("button", { name: /Send message/ }).click();
    await expect(page.getByRole("heading", { name: "Thanks for reaching out." })).toBeVisible();
  });

  test("Labs product page shows honest status and the product template", async ({ page }) => {
    await page.goto("/labs/products/ai-coaching-platform");
    await expect(page.locator(".product-status").first()).toHaveText("In development");
    await expect(page.getByText("An innovation brand of")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Key features" })).toBeVisible();
  });

  test("sample insight articles are not indexed; unknown routes are 404 and noindex", async ({ page }) => {
    await page.goto("/insights/confidence-is-a-skill-you-can-practise");
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
    await page.goto("/this-does-not-exist");
    await expect(page.getByRole("heading", { name: "We couldn’t find that page." })).toBeVisible();
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
  });

  test("contact page passes an automated axe scan", async ({ page }) => {
    await page.goto("/contact");
    await page.getByRole("button", { name: "No thanks" }).click();
    const results = await new AxeBuilder({ page }).include("form.contact-form").withTags(["wcag2a", "wcag2aa"]).analyze();
    expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.length}`)).toEqual([]);
  });
});
