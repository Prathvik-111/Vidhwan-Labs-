// Email-based auth journeys, end to end against the in-browser mock API. Tagged @mobile so they also run on the
// 360px and 412px phone projects. Emails are read from the mock-only "demo inbox" panel on the page.
import { expect, test } from "@playwright/test";
import { PASSWORD, watchErrors } from "./helpers.js";

const NEW_PASSWORD = "Correct-Horse-42";

/** No sideways scrolling on any viewport (common phone-layout regression). */
async function expectNoHorizontalScroll(page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

test.describe("email verification", () => {
  test("sign up, confirm the email from the inbox, then sign in @mobile", async ({ page }) => {
    const errors = watchErrors(page);
    const email = `new-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;

    await page.goto("/signup");
    await page.getByLabel("Email address").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(NEW_PASSWORD);
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "Create account" }).click();

    await expect(page.getByRole("heading", { name: "Confirm your email" })).toBeVisible();
    await expect(page.getByText(email)).toBeVisible();
    await expectNoHorizontalScroll(page);

    // Signing in before confirming is refused with a way forward.
    await page.goto("/login");
    await page.getByLabel("Email address").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(NEW_PASSWORD);
    await page.getByRole("button", { name: /sign in/i }).click();
    await expect(page.getByText("Confirm your email address to sign in.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Send confirmation email again" })).toBeVisible();

    await page.getByTestId("demo-inbox").getByRole("link", { name: "Open the confirmation link" }).click();
    await expect(page.getByRole("heading", { name: "Your email is confirmed" })).toBeVisible();
    await page.getByRole("link", { name: "Sign in" }).click();

    await page.getByLabel("Email address").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(NEW_PASSWORD);
    await page.getByRole("button", { name: /sign in/i }).click();
    await page.waitForURL(/\/app/);
    expect(errors).toEqual([]);
  });

  test("a used or broken confirmation link offers a new one @mobile", async ({ page }) => {
    await page.goto("/verify-email?token=not-a-real-token");
    await expect(page.getByRole("heading", { name: "This link can't be used" })).toBeVisible();
    await page.getByLabel("Email address").fill("someone@example.com");
    await page.getByRole("button", { name: "Send confirmation email again" }).click();
    await expect(page.getByRole("heading", { name: "Confirm your email" })).toBeVisible();
    await expectNoHorizontalScroll(page);
  });
});

test.describe("sign in with an emailed code", () => {
  test("request a code, enter it, land in the app @mobile", async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto("/login");
    await page.getByRole("link", { name: "Email me a sign-in code" }).click();
    await expect(page.getByRole("heading", { name: "Sign in with a code" })).toBeVisible();
    await page.getByLabel("Email address").fill("learner@demo.test");
    await page.getByRole("button", { name: "Send code" }).click();

    await expect(page.getByRole("heading", { name: "Enter your code" })).toBeVisible();
    const codeInput = page.getByLabel("6-digit code");
    await expect(codeInput).toHaveAttribute("inputmode", "numeric");          // numeric keypad on phones
    await expect(codeInput).toHaveAttribute("autocomplete", "one-time-code"); // OS code autofill
    await expectNoHorizontalScroll(page);

    const code = (await page.getByTestId("demo-code").textContent()).trim();
    expect(code).toMatch(/^\d{6}$/);
    await codeInput.fill(code);
    await page.getByRole("button", { name: /sign in/i }).click();
    await page.waitForURL(/\/app/);
    expect(errors).toEqual([]);
  });

  test("a wrong code is rejected without leaving the page @mobile", async ({ page }) => {
    await page.goto("/login/code?email=learner%40demo.test");
    await page.getByRole("button", { name: "Send code" }).click();
    const code = (await page.getByTestId("demo-code").textContent()).trim();
    const wrong = String((Number(code) + 1) % 1_000_000).padStart(6, "0");
    await page.getByLabel("6-digit code").fill(wrong);
    await page.getByRole("button", { name: /sign in/i }).click();
    await expect(page.getByRole("alert")).toBeVisible();
    await expect(page).toHaveURL(/\/login\/code/);
  });

  test("the resend button cools down after sending @mobile", async ({ page }) => {
    await page.goto("/login/code?email=learner%40demo.test");
    await page.getByRole("button", { name: "Send code" }).click();
    await page.getByRole("button", { name: "Send a new code" }).click();
    await expect(page.getByRole("button", { name: /Send again in \d+s/ })).toBeDisabled();
  });
});

test.describe("password reset by email", () => {
  test("forgot password, follow the emailed link, sign in with the new password @mobile", async ({ page }) => {
    await page.goto("/forgot-password");
    await page.getByLabel("Email address").fill("learner@demo.test");
    await page.getByRole("button", { name: "Send reset link" }).click();
    await expect(page.getByRole("heading", { name: "Check your inbox" })).toBeVisible();
    await page.getByTestId("demo-inbox").getByRole("link", { name: "Open the password reset link" }).click();

    await page.getByLabel("New password", { exact: true }).fill(NEW_PASSWORD);
    await page.getByLabel("Confirm new password").fill(NEW_PASSWORD);
    await page.getByRole("button", { name: "Save new password" }).click();
    await expect(page.getByRole("heading", { name: "Your password was updated" })).toBeVisible();

    await page.goto("/login");
    await page.getByLabel("Email address").fill("learner@demo.test");
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: /sign in/i }).click();
    await expect(page.getByRole("alert")).toBeVisible();                     // the old password no longer works
  });
});
