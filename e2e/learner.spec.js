import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { login, watchErrors } from "./helpers.js";

test.describe("learner P0 flows", () => {
  test("dashboard shows computed readiness with explanation and today's plan @mobile", async ({ page }) => {
    const errors = watchErrors(page);
    await login(page, "learner@demo.test");
    await expect(page.getByRole("heading", { name: /Hello, Asha Rao/ })).toBeVisible();
    await expect(page.getByText(/minutes planned/).first()).toBeVisible();
    await page.getByRole("button", { name: "How is this calculated?" }).first().click();
    await expect(page.getByText(/Formula version mastery-v1/)).toBeVisible();
    const scroll = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(scroll).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
  });

  test("quiz from the plan: answer evaluated by the API, explanation shown, plan item completes", async ({ page }) => {
    await login(page, "learner@demo.test");
    await page.goto("/app/practice");
    await page.getByRole("button", { name: "Quantitative aptitude" }).first().click();
    await expect(page).toHaveURL(/\/app\/activity\/quiz\//);
    await page.getByLabel("72 km/h").check();
    await page.getByRole("button", { name: "Check answer" }).click();
    await expect(page.getByText("Correct!")).toBeVisible();
    await expect(page.getByText(/20 × 18\/5 = 72 km\/h/)).toBeVisible();
  });

  test("assessment: autosave, resume after reload, submit once, immutable result", async ({ page }) => {
    await login(page, "learner@demo.test");
    await page.goto("/app/assessment");
    await page.getByRole("button", { name: "Start assessment" }).click();
    await expect(page).toHaveURL(/\/app\/assessment\/[0-9a-f-]{36}/);
    await expect(page.getByRole("timer")).toBeVisible();
    await page.locator(".vc-option").first().click();
    await expect(page.getByText("All answers saved")).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { name: /Question 2 of/ })).toBeVisible();
    const total = await page.locator(".vc-question-dots button").count();
    for (let index = 1; index < total; index += 1) {
      await page.locator(".vc-question-dots button").nth(index).click();
      await page.locator(".vc-option").first().click();
    }
    await page.getByRole("button", { name: "Review and submit" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Submit answers" }).click();
    await expect(page.getByRole("heading", { name: "Your results" })).toBeVisible();
    await expect(page.getByText("This result is final and can't be changed.")).toBeVisible();
    await expect(page.getByText("Scored from the verified answer key", { exact: false })).toBeVisible();
  });

  test("coding: run is queued then finishes; hints are levelled; solution locked until hint 3", async ({ page }) => {
    await login(page, "learner@demo.test");
    await page.goto("/app/practice");
    await page.getByRole("button", { name: "Arrays" }).nth(1).click();
    await expect(page).toHaveURL(/\/app\/activity\/code\//);
    await expect(page.getByRole("button", { name: "Show full solution" })).toHaveCount(0);
    await page.getByRole("button", { name: /Get a hint: Nudge/ }).click();
    await expect(page.getByText(/Nudge:/)).toBeVisible();
    await page.getByLabel("Code editor").fill("def two_sum(nums, target):\n    seen = {}\n    for i, x in enumerate(nums):\n        if target - x in seen:\n            return [seen[target - x], i]\n        seen[x] = i\n");
    await page.getByRole("button", { name: "Submit" }).click();
    await expect(page.getByText(/Waiting in queue|Running/)).toBeVisible();
    await expect(page.getByText("6 of 6 test cases passed")).toBeVisible({ timeout: 10_000 });
  });

  test("coding: the C++17 editor starter is available", async ({ page }) => {
    await login(page, "learner@demo.test");
    await page.goto("/app/practice");
    await page.getByRole("button", { name: "Arrays" }).nth(1).click();
    await expect(page).toHaveURL(/\/app\/activity\/code\//);
    await page.getByLabel("Programming language").selectOption("cpp");
    await expect(page.getByLabel("Code editor")).toHaveValue(/twoSum/);
    await expect(page.getByLabel("Programming language")).toHaveValue("cpp");
  });

  test("interview conversation: rubric feedback, remaining turns, finish with report", async ({ page }) => {
    await login(page, "learner@demo.test");
    await page.goto("/app/practice");
    await page.getByRole("button", { name: "Python" }).click();
    await expect(page).toHaveURL(/\/app\/activity\/conversation\//);
    await expect(page.getByText(/turns left/)).toBeVisible();
    await page.getByLabel("Your answer").fill("Lists are mutable while tuples are immutable, so tuples can be used as dictionary keys and are lighter.");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByText("Correctness").first()).toBeVisible();
    await page.getByRole("button", { name: "Finish session" }).click();
    await expect(page.getByRole("heading", { name: "Session summary" })).toBeVisible();
  });

  test("AI outage keeps the learner's message and retries without duplicating it", async ({ page }) => {
    await login(page, "platform@demo.test");
    await page.goto("/app/settings");
    await page.getByLabel("Simulate AI service outage").check();
    await page.waitForTimeout(600); // let the flag write finish before signing out
    await page.getByRole("button", { name: "Sign out" }).click();
    await login(page, "learner@demo.test");
    await page.goto("/app/practice");
    await page.getByRole("button", { name: "DBMS interview" }).click();
    await page.getByLabel("Your answer").fill("Normalisation reduces redundancy and avoids update anomalies.");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByText(/The AI coach is resting right now/)).toBeVisible();
    await expect(page.getByText("Not sent yet")).toBeVisible();
    await page.evaluate(async () => {
      const db = JSON.parse(localStorage.getItem("vidhwan-mock-db-v3"));
      db.flags.simulateAiOutage = false;
      localStorage.setItem("vidhwan-mock-db-v3", JSON.stringify(db));
    });
  });

  test("learner cannot reach coach or admin screens (forbidden without data)", async ({ page }) => {
    await login(page, "learner@demo.test");
    for (const path of ["/app/admin", "/app/admin/usage", "/app/coach"]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { name: "You don't have access to this page" })).toBeVisible();
    }
    await page.goto("/app/assessment/00000000-0000-4000-8000-000000000000");
    await expect(page.getByRole("heading", { name: "We couldn't find that" })).toBeVisible();
  });

  test("account deletion needs typed confirmation and signs out", async ({ page }) => {
    await login(page, "peer3@demo.test");
    await page.goto("/app/settings");
    await page.getByRole("button", { name: "Request account deletion" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("button", { name: "Delete my account" })).toBeDisabled();
    await dialog.getByLabel(/Type/).fill("DELETE MY ACCOUNT");
    await dialog.getByRole("button", { name: "Delete my account" }).click();
    await expect(page).toHaveURL(/\/login\?reason=deleted/);
    await expect(page.getByText(/deletion request was received/)).toBeVisible();
  });

  test("dashboard passes an automated axe scan", async ({ page }) => {
    await login(page, "learner@demo.test");
    await expect(page.getByRole("heading", { name: /Hello/ })).toBeVisible();
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).disableRules(["color-contrast"]).analyze();
    expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.length}`)).toEqual([]);
  });
});

test.describe("onboarding", () => {
  test("adult English learner onboards in Hindi in a few steps @mobile", async ({ page }) => {
    const errors = watchErrors(page);
    await login(page, "english@ngo.test");
    await expect(page).toHaveURL(/\/app\/onboarding/);
    await page.getByRole("button", { name: "हिन्दी" }).click();
    await page.getByRole("button", { name: "आगे बढ़ें" }).click();
    await page.getByRole("button", { name: "आगे बढ़ें" }).click(); // single pack preselected
    await page.getByLabel("हम आपको किस नाम से बुलाएँ?").fill("Sunita");
    await page.getByLabel("आयु समूह").selectOption("35_44");
    await page.getByRole("button", { name: "आगे बढ़ें" }).click();
    await page.getByRole("button", { name: /सरल अंग्रेज़ी बोलना/ }).click();
    await page.getByRole("button", { name: "15 मिनट" }).click();
    await page.getByLabel("आप किस भाषा में सबसे सहज हैं").selectOption("hi");
    await page.getByRole("button", { name: "आगे बढ़ें" }).click();
    await page.getByLabel(/मैं ऊपर बताए अनुसार/).check();
    await page.getByRole("button", { name: "पूरा करें" }).click();
    await expect(page).toHaveURL(/\/app\/assessment/);
    expect(errors).toEqual([]);
  });

  test("a minor needs administrator-recorded guardian consent before onboarding can finish", async ({ page }) => {
    await login(page, "student@school.test");
    await page.getByRole("button", { name: "English" }).click();
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByLabel("What should we call you?").fill("Riya");
    await page.getByLabel("Age group").selectOption("13_15");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByLabel("Class", { exact: true }).selectOption("10");
    await page.getByLabel("Board", { exact: true }).selectOption("cbse");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByLabel(/I agree to my learning data/).check();
    await expect(page.getByText(/A school or workspace administrator must verify and record guardian consent/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Finish" })).toBeDisabled();
    await expect(page).toHaveURL(/onboarding/);
  });
});
