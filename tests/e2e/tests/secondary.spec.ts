import { expect, test } from "@playwright/test";

async function waitForEmulator(page: import("@playwright/test").Page) {
  await expect(page.getByTestId("connection-pill")).toContainText("Emulator (simulated)");
}

test.describe("Playground", () => {
  test("generates content, runs the sandboxed custom generator and controls continuous printing", async ({ page }) => {
    await page.goto("/#playground");
    await waitForEmulator(page);
    await expect(page.getByTestId("playground-generator-list")).toBeVisible();
    expect(await page.locator('[data-testid^="playground-generator-"]').count()).toBeGreaterThan(20);

    // Surprise me renders a new seeded output.
    await page.getByTestId("playground-surprise").click();
    await expect(page.getByTestId("playground-preview").locator('[data-testid="paper-preview-canvas"]')).toBeVisible();

    // Select a specific generator and regenerate.
    await page.getByTestId("playground-generator-maze").click();
    await expect(page.getByTestId("playground-preview").locator('[data-testid="paper-preview-canvas"]')).toBeVisible();
    const seedBefore = await page.getByTestId("playground-seed").inputValue();
    await page.getByTestId("playground-regenerate").click();
    await expect(page.getByTestId("playground-seed")).not.toHaveValue(seedBefore);

    // Custom generator runs inside a Web Worker.
    await page.getByRole("button", { name: "Custom generator" }).click();
    await page.getByTestId("playground-custom-run").click();
    await expect(page.getByText(/^\d+ ms$/)).toBeVisible();
    await expect(page.getByTestId("playground-preview").locator('[data-testid="paper-preview-canvas"]')).toBeVisible();

    // Continuous printing requires arming and exposes Emergency Stop.
    await page.getByRole("button", { name: "Continuous printing" }).click();
    await expect(page.getByTestId("continuous-start")).toBeDisabled();
    await page.getByTestId("continuous-arm").check();
    await expect(page.getByTestId("continuous-start")).toBeEnabled();
    await page.getByTestId("continuous-start").click();
    await expect(page.getByTestId("emergency-stop")).toBeVisible();
    await page.getByTestId("emergency-stop").click();
    await expect(page.getByTestId("emergency-stop")).toBeHidden();
    await expect(page.getByTestId("continuous-status")).toBeVisible();
  });
});

test.describe("Devices dashboard", () => {
  test("shows simulated device data, runs a test print and toggles paper-out", async ({ page }) => {
    await page.goto("/#devices");
    await waitForEmulator(page);
    await expect(page.getByTestId("connection-card")).toBeVisible();
    await expect(page.getByTestId("dashboard-card")).toContainText("OpenPrint Emulator");
    await expect(page.getByTestId("dashboard-card")).toContainText("Simulated");

    // Test print reaches the emulator queue/dashboard.
    await page.getByTestId("device-test-print").click();
    await expect(page.locator("[role=status]").filter({ hasText: /Test print queued|Print confirmed|completed/i }).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.locator("text=Completed").first()).toBeVisible({ timeout: 30_000 });

    // Emulator-only paper-out simulation toggle.
    const paperOut = page.getByTestId("device-paper-out").getByRole("switch");
    await paperOut.click();
    await expect(paperOut).toHaveAttribute("aria-checked", "true");
    await paperOut.click();
    await expect(paperOut).toHaveAttribute("aria-checked", "false");

    // Emulator has a reconstructed output preview after a job.
    await expect(page.getByTestId("paper-preview-canvas").first()).toBeVisible();

    // Daemon probe completes (offline when no daemon is running).
    await page.getByTestId("daemon-check").click();
    await expect(page.getByTestId("daemon-status")).toBeVisible();
  });

  test("switches transport mode to Bluetooth and back to the emulator", async ({ page }) => {
    await page.goto("/#devices");
    await waitForEmulator(page);
    await page.getByTestId("mode-bluetooth").click();
    await expect(page.getByTestId("connection-pill")).not.toContainText("Emulator");
    await page.getByTestId("mode-emulator").click();
    await waitForEmulator(page);
    await expect(page.getByTestId("dashboard-card")).toContainText("OpenPrint Emulator");
  });
});

test.describe("Developer tools", () => {
  test("inspects the pipeline raster, checks CRC-8 and gates raw writes behind developer mode", async ({ page }) => {
    await page.goto("/");
    await waitForEmulator(page);
    await expect(page.getByTestId("paper-preview-canvas")).toBeVisible();

    await page.getByTestId("nav-developer").click();
    await expect(page.getByTestId("dev-pipeline-card")).toBeVisible();
    await expect(page.getByTestId("dev-pipeline-card")).toContainText("384");

    // CRC-8 known vector: payload 32 -> 0x9E.
    await page.getByTestId("dev-crc-input").fill("32");
    await expect(page.getByTestId("dev-crc-result")).toContainText("9E");

    // Raw writes are disabled until developer mode is enabled.
    await page.getByTestId("dev-hex-input").fill("A3 00");
    await expect(page.getByTestId("dev-hex-send")).toBeDisabled();
    await page.getByTestId("dev-mode-toggle").click();
    await expect(page.getByTestId("dev-hex-send")).toBeEnabled();
    await page.getByTestId("dev-hex-send").click();
    await expect(page.getByTestId("dev-hex-error")).toHaveCount(0);

    // Applying a session-only custom profile updates the profile JSON.
    await page.getByTestId("dev-chunk-size").fill("20");
    await page.getByTestId("dev-apply-profile").click();
    await expect(page.getByTestId("dev-profile-json")).toContainText("custom");
    await page.getByTestId("dev-reset-profile").click();

    // Packet capture export produces a JSON download.
    const downloadPromise = page.waitForEvent("download");
    await page.getByTestId("dev-export-capture").click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/capture.*\.json$/);
  });
});

test.describe("Settings", () => {
  test("switches theme, toggles retention and clears history with confirmation", async ({ page }) => {
    await page.goto("/#settings");
    await waitForEmulator(page);
    await page.getByTestId("settings-theme-dark").click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.getByTestId("settings-theme-light").click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

    const retain = page.getByTestId("settings-retain").getByRole("switch");
    await expect(retain).toHaveAttribute("aria-checked", "true");
    await retain.click();
    await expect(retain).toHaveAttribute("aria-checked", "false");
    await retain.click();
    await expect(retain).toHaveAttribute("aria-checked", "true");

    // Paper limit field exists and accepts a value.
    await expect(page.getByTestId("settings-max-paper")).toBeVisible();

    // Clear history is a two-step confirmation.
    await page.getByTestId("settings-clear-history").click();
    await expect(page.getByTestId("settings-clear-history")).toContainText(/again|confirm/i);
    await page.getByTestId("settings-clear-history").click();
    await expect(page.locator("[role=status]").filter({ hasText: /history|cleared/i }).first()).toBeVisible();

    // Browser capability + about sections are present.
    await expect(page.getByTestId("settings-browser")).toBeVisible();
    await expect(page.getByTestId("settings-about")).toContainText("OpenPrint");
  });
});
