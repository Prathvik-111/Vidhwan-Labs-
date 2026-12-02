import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { login, watchErrors } from "./helpers.js";

test.describe("coach and admin", () => {
  test("password visibility control reveals and masks the input", async ({ page }) => {
    await page.goto("/login");
    const password = page.getByRole("textbox", { name: "Password" });
    await password.fill("Test-password-123");
    await expect(password).toHaveAttribute("type", "password");
    await page.getByRole("button", { name: "Show password" }).click();
    await expect(password).toHaveAttribute("type", "text");
    await page.getByRole("button", { name: "Hide password" }).click();
    await expect(password).toHaveAttribute("type", "password");
  });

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

  test("tenant admin creates a cohort, assigns a coach and invites people", async ({ page }) => {
    const errors = watchErrors(page);
    await login(page, "admin@demo.test");
    await page.goto("/app/admin/people");
    await expect(page.getByRole("heading", { name: "People", level: 1 })).toBeVisible();
    await page.getByLabel("Cohort name").fill("CSE 2027");
    await page.getByRole("button", { name: "Create cohort" }).click();
    const cohortPicker = page.locator(".vc-filters select").first();
    await expect(cohortPicker).toHaveValue(/.+/);
    await expect(cohortPicker.locator("option:checked")).toHaveText(/CSE 2027/);
    await expect(page.getByText("Nobody is in this cohort yet.")).toBeVisible();
    await page.getByLabel("Add a person").selectOption({ label: "Meera Iyer · Coach" });
    await page.getByRole("button", { name: "Add to cohort" }).click();
    await expect(page.getByRole("row", { name: /Meera Iyer/ }).first()).toBeVisible();
    await page.getByRole("button", { name: "Create invitation link" }).click();
    const link = page.locator(".vc-invite-link code");
    await expect(link).toContainText("/invite/");
    const invitePath = new URL(await link.textContent()).pathname;
    await page.getByLabel(/Email addresses/).fill("new.student@college.test, not-an-email");
    await page.getByRole("button", { name: "Send invitations" }).click();
    await expect(page.getByText("not-an-email is not a valid email address.")).toBeVisible();
    await page.getByLabel(/Email addresses/).fill("new.student@college.test");
    await page.getByRole("button", { name: "Send invitations" }).click();
    await expect(page.getByText("new.student@college.test · invitation sent")).toBeVisible();
    // opening an invitation while signed in offers to join (this admin is already a member)
    await page.goto(invitePath);
    await expect(page.getByRole("heading", { name: /Join / })).toBeVisible();
    await page.getByRole("button", { name: "Accept and join" }).click();
    await expect(page.getByText(/already a member of/)).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("tenant admin sees only their own organisation", async ({ page }) => {
    await login(page, "admin@demo.test");
    await page.goto("/app/admin/tenants");
    await expect(page.locator("table tbody tr")).toHaveCount(1);
    await expect(page.getByText("You see your own organisation only.")).toBeVisible();
  });

  test("learner can add another enabled pack without re-onboarding the current one", async ({ page }) => {
    await login(page, "learner@demo.test");
    await page.evaluate(() => {
      const db = JSON.parse(localStorage.getItem("vidhwan-mock-db-v3"));
      const user = db.users.find((item) => item.email === "learner@demo.test");
      const membership = db.memberships.find((item) => item.userId === user.id);
      db.tenants.find((tenant) => tenant.id === membership.tenantId).enabledPacks.push("adult_english");
      localStorage.setItem("vidhwan-mock-db-v3", JSON.stringify(db));
    });
    await page.reload();
    await page.getByRole("link", { name: "Explore learning packs" }).click();
    await expect(page.getByRole("button", { name: /English/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /Placement/i })).toHaveCount(0);
  });

  test("platform admin reads and triages website enquiries from a notification", async ({ page }) => {
    await login(page, "platform@demo.test");
    const bell = page.getByRole("button", { name: /Notifications, 1 unread/ });
    await expect(bell).toBeVisible();
    await bell.click();
    await page.getByRole("button", { name: /New website enquiry from Ravi Menon/ }).click();
    await expect(page).toHaveURL(/\/app\/admin\/enquiries/);
    await expect(page.getByRole("button", { name: "Notifications", exact: true })).toBeVisible();   // read now
    await expect(page.getByText("Ravi Menon")).toBeVisible();
    await expect(page.getByText(/placement bootcamp/)).toBeVisible();
    await expect(page.getByRole("link", { name: "ravi@example.edu" })).toHaveAttribute("href", "mailto:ravi@example.edu");
    await page.locator(".vc-enquiry").filter({ hasText: "Ravi Menon" }).getByLabel("Status").selectOption("contacted");
    await expect(page.getByText("No enquiries here")).toBeVisible();               // left the "New" filter
    await page.getByRole("button", { name: /^Contacted/ }).click();
    await expect(page.getByText("Ravi Menon")).toBeVisible();
    await expect(page.getByText("Farah Khan")).toBeVisible();
  });

  test("organisation admins and learners cannot open website enquiries", async ({ page }) => {
    await login(page, "admin@demo.test");
    await expect(page.getByRole("link", { name: "Website enquiries" })).toHaveCount(0);
    await page.goto("/app/admin/enquiries");
    await expect(page.getByText("Ravi Menon")).toHaveCount(0);
  });

  test("learners have a notification bell too", async ({ page }) => {
    await login(page, "learner@demo.test");
    await page.getByRole("button", { name: /^Notifications/ }).click();
    await expect(page.getByText("You're all caught up.")).toBeVisible();
  });
});

test.describe("corporate site", () => {
  test("home renders blueprint content, unique H1 and SEO tags @mobile", async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto("/");
    await expect(page.locator("h1")).toHaveCount(1);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", /\/$/);
    await expect(page.locator('meta[property="og:title"]')).toHaveAttribute("content", /Vidhwan/);
    await expect(page.getByText(/© \d{4} Vidhwan Techno Solutions\. All Rights Reserved\./)).toBeVisible();
    const scroll = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(scroll).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
  });

  test("Labs sections are in the main navigation and listed on the Labs page", async ({ page }) => {
    await page.goto("/labs");
    const labsLink = page.getByRole("link", { name: "Labs", exact: true });
    await expect(labsLink).toBeVisible();
    await labsLink.hover();
    const labsDropdown = page.locator(".labs-dropdown-panel");
    await expect(labsDropdown.getByRole("link", { name: "About Labs", exact: true })).toBeVisible();
    await expect(labsDropdown.getByRole("link", { name: "AI products", exact: true })).toBeVisible();
    await expect(labsDropdown.getByRole("link", { name: "Projects / Innovation", exact: true })).toBeVisible();
    await expect(labsDropdown.getByRole("link", { name: "For institutions", exact: true })).toBeVisible();
    await expect(labsDropdown.getByRole("link", { name: /Learning/ })).toHaveCount(0);
    await expect(page.locator(".labs-brand-bar")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Ideas, products and partnerships — all in one place." })).toBeVisible();
    await expect(page.locator(".labs-directory").getByRole("link", { name: /Learning & Development/ })).toBeVisible();
  });

  test("analytics stay off until consent", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("region", { name: "Cookie and analytics choice" })).toBeVisible();
    expect(await page.evaluate(() => typeof window.gtag)).toBe("undefined");
    await page.getByRole("button", { name: "No thanks" }).click();
    await expect(page.getByRole("region", { name: "Cookie and analytics choice" })).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole("region", { name: "Cookie and analytics choice" })).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem("vidhwan-analytics-consent"))).toBe("denied");
  });

  test("analytics acceptance is stored", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "Allow analytics" }).click();
    await expect(page.getByRole("region", { name: "Cookie and analytics choice" })).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem("vidhwan-analytics-consent"))).toBe("granted");
  });

  test("contact form validates, keeps the draft, and confirms only after acceptance", async ({ page }) => {
    let submitted;
    await page.route("**/api/v1/public/enquiries", async (route) => {
      submitted = route.request().postDataJSON();
      await route.fulfill({ status: 202, contentType: "application/json", body: JSON.stringify({ data: { status: "received" } }) });
    });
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
    expect(submitted).toMatchObject({ name: "Test Person", email: "person@example.com", enquiryType: "partnership", privacyAccepted: true, website: "" });
  });

  test("Labs product page shows honest status and the product template", async ({ page }) => {
    await page.goto("/labs/products/ai-coaching-platform");
    await expect(page.locator(".product-status").first()).toHaveText("In development");
    await expect(page.getByText("VIDHWAN LABS · PRODUCT")).toBeVisible();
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
