// The sign-in form and the account panel's sign-out, through the UI: signing in loads better-auth's client on use
// (lib/authActions), while reading the session and signing out are lib/sessionStore's own requests.
import { test, expect } from "@playwright/test";

test.use({ storageState: { cookies: [], origins: [] } });

test("sign up in the form, stay signed in over a reload, sign out, sign in again", async ({ page }) => {
  const email = `signinout_${Date.now()}@example.com`;
  const password = "e2e-pass-12345";
  const submit = page.locator(".login-submit");
  const signedIn = page.locator(".app-topbar nav").first().or(page.getByText("Use browser storage", { exact: false }).first());
  const fill = async () => {
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
  };

  await page.goto("/");
  await page.locator(".login-toggle").click();
  await page.getByLabel("Name").fill("Sign In Out");
  await fill();
  await submit.click();
  await expect(signedIn.first()).toBeVisible({ timeout: 30_000 });

  await page.reload();
  await expect(signedIn.first()).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".login-form")).toHaveCount(0);
  const opfs = page.getByText("Use browser storage", { exact: false }).first();
  if (await opfs.isVisible().catch(() => false)) await opfs.click();

  await page.getByRole("button", { name: /Sign In Out/ }).first().click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.locator(".login-form")).toBeVisible({ timeout: 30_000 });
  expect(await (await page.request.get("/api/auth/get-session")).json()).toBeNull();

  await fill();
  await page.getByLabel("Password", { exact: true }).fill("not-the-password");
  await submit.click();
  await expect(page.locator(".login-form [role=alert]")).toBeVisible();
  await page.getByLabel("Password", { exact: true }).fill(password);
  await submit.click();
  await expect(signedIn.first()).toBeVisible({ timeout: 30_000 });
});
