export const PASSWORD = "Demo@2026";

export async function login(page, email) {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL(/\/app/);
}

/** Fail the test on uncaught errors (ignores blocked font requests in CI sandboxes). */
export function watchErrors(page) {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error" && !/fonts\.g|net::ERR/.test(message.text())) errors.push(message.text()); });
  return errors;
}
