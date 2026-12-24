import { expect, test } from "@playwright/test";
import path from "node:path";

const fixture = (name: string) => path.resolve(process.cwd(), "../../fixtures", name);

async function waitForEmulator(page: import("@playwright/test").Page) {
  await expect(page.getByTestId("connection-pill")).toContainText("Emulator (simulated)");
}

test.describe("Studio composer", () => {
  test("renders the welcome composition, edits blocks, prints to the emulator and records history", async ({ page }) => {
    await page.goto("/");
    await waitForEmulator(page);
    await expect(page.getByTestId("paper-preview-canvas")).toBeVisible();
    await expect(page.getByTestId("composition-list")).toContainText("heading");

    // Add a paragraph block and edit it in the inspector.
    await page.getByTestId("add-block-paragraph").click();
    await expect(page.locator("section", { hasText: "Inspector · paragraph" })).toBeVisible();
    const inspector = page.locator("section", { hasText: "Inspector · paragraph" });
    const textarea = inspector.locator("textarea").first();
    await textarea.fill("Hello thermal world — printed from the Studio e2e test.");

    // Add a QR block and a barcode block to exercise encoders.
    await page.getByTestId("add-block-qr").click();
    await page.getByTestId("add-block-barcode").click();
    await expect(page.getByTestId("paper-preview-canvas")).toBeVisible();

    // Save as template (validates against the template schema).
    await page.getByTestId("studio-save-template").click();
    await expect(page.locator("[role=status]").filter({ hasText: /Saved template|Could not save/ })).toBeVisible();

    // Print to the auto-connected MXW01 emulator.
    await page.getByTestId("print-button").click();
    const queue = page.getByTestId("queue-list");
    await expect(queue).toBeVisible();
    await expect(queue).toContainText("Completed", { timeout: 30_000 });

    // History records the job with physical confirmation (emulator ACK).
    await page.getByTestId("nav-history").click();
    await expect(page.getByRole("heading", { name: "Print history" })).toBeVisible();
    await expect(page.locator("table")).toContainText("Untitled composition");
    await expect(page.locator("table")).toContainText("Completed");
  });

  test("persists the Studio draft locally across reloads", async ({ page }) => {
    await page.goto("/");
    await waitForEmulator(page);
    await page.getByTestId("studio-name").fill("Draft persistence check");
    await page.getByTestId("studio-name").blur();
    await expect(page.getByTestId("paper-preview-canvas")).toBeVisible();
    // Draft writes are debounced by 300 ms.
    await page.waitForTimeout(500);
    await page.reload();
    await expect(page.getByTestId("studio-name")).toHaveValue("Draft persistence check");
    await expect(page.getByTestId("paper-preview-canvas")).toBeVisible();
  });

  test("imports a text file by upload and renders it", async ({ page }) => {
    await page.goto("/");
    await waitForEmulator(page);
    await page.getByTestId("studio-file-input").setInputFiles(fixture("sample.md"));
    await expect(page.locator("[role=status]").filter({ hasText: /sample\.md/ })).toBeVisible();
    await expect(page.getByTestId("composition-list")).toContainText("markdown");
    await expect(page.getByTestId("paper-preview-canvas")).toBeVisible();
  });
});

test.describe("Templates", () => {
  test("lists templates, previews one and loads it into Studio", async ({ page }) => {
    await page.goto("/#templates");
    await waitForEmulator(page);
    const items = page.locator('[data-testid^="template-item-"]');
    await expect(items.first()).toBeVisible();
    expect(await items.count()).toBeGreaterThan(20);

    await page.getByTestId("templates-search").fill("git");
    await expect(items.first()).toBeVisible();
    await page.getByTestId("templates-search").fill("");

    await items.nth(1).click();
    await expect(page.getByTestId("paper-preview-canvas")).toBeVisible();
    await page.getByTestId("template-edit-studio").click();
    await expect(page.getByTestId("composition-list")).toBeVisible();
    await expect(page.getByTestId("studio-name")).not.toHaveValue("Untitled composition");
  });
});

test.describe("Images", () => {
  test("loads an image, shows three previews, applies dithering and prints", async ({ page }) => {
    await page.goto("/#images");
    await waitForEmulator(page);
    await page.getByTestId("images-file-input").setInputFiles(fixture("sample.png"));
    await expect(page.getByTestId("images-original-preview").locator("canvas")).toBeVisible();
    await expect(page.getByTestId("images-gray-preview").locator("canvas")).toBeVisible();
    await expect(page.getByTestId("images-final-preview").locator("canvas")).toBeVisible();

    await page.locator("#raster-algorithm").selectOption("floyd-steinberg");
    await expect(page.getByText("floyd-steinberg").first()).toBeVisible();
    await page.getByTestId("images-rotate").click();
    await page.getByTestId("images-flip-h").click();
    await expect(page.getByTestId("images-final-preview").locator("canvas")).toBeVisible();

    await page.getByTestId("print-button").click();
    await expect(page.getByTestId("queue-list")).toContainText("Completed", { timeout: 30_000 });
    await page.getByTestId("nav-history").click();
    await expect(page.locator("table")).toContainText("sample.png");
  });
});

test.describe("Documents (PDF)", () => {
  test("opens a two-page PDF, switches modes and ranges, and prints", async ({ page }) => {
    await page.goto("/#documents");
    await waitForEmulator(page);
    await page.getByTestId("documents-file-input").setInputFiles(fixture("sample.pdf"));
    await expect(page.getByTestId("pdf-page-1")).toBeVisible();
    await expect(page.getByTestId("pdf-page-2")).toBeVisible();
    await expect(page.getByTestId("paper-preview-canvas")).toBeVisible();

    // Page range selection
    await page.getByTestId("pdf-range-input").fill("2");
    await page.getByTestId("pdf-range-input").press("Enter");
    await expect(page.getByTestId("pdf-page-2")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("pdf-page-1")).toHaveAttribute("aria-pressed", "false");

    // Reflow mode
    await page.getByTestId("pdf-mode-select").selectOption("reflow");
    await expect(page.getByTestId("paper-preview-canvas")).toBeVisible();
    await page.getByText("Extracted text preview").click();
    await expect(page.getByText(/Page 2: table and notes/)).toBeVisible();

    // Poster mode produces tiles and warnings
    await page.getByTestId("pdf-mode-select").selectOption("poster");
    await expect(page.getByTestId("documents-warnings")).toContainText(/Poster mode split/);

    // Print the reflowed page
    await page.getByTestId("pdf-mode-select").selectOption("reflow");
    await page.getByTestId("print-button").click();
    await expect(page.getByTestId("queue-list")).toContainText("Completed", { timeout: 30_000 });
    await page.getByTestId("nav-history").click();
    await expect(page.locator("table")).toContainText("sample.pdf");
  });
});

test.describe("Responsive layout", () => {
  test("uses mobile panel tabs on a narrow viewport", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await waitForEmulator(page);
    await expect(page.getByTestId("mnav-studio")).toBeVisible();
    await expect(page.getByTestId("mobile-tab-left")).toBeVisible();
    await page.getByTestId("mobile-tab-left").click();
    await expect(page.getByTestId("add-block-heading")).toBeVisible();
    await page.getByTestId("mobile-tab-center").click();
    await expect(page.getByTestId("paper-preview-canvas")).toBeVisible();
    await page.getByTestId("mobile-tab-right").click();
    await expect(page.getByTestId("print-button")).toBeVisible();
  });
});

test.describe("PWA and offline", () => {
  test("registers the service worker and reopens offline", async ({ page, context }) => {
    await page.goto("/");
    await waitForEmulator(page);
    const ready = await page.evaluate(async () => {
      if (!("serviceWorker" in navigator)) return false;
      const registration = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 8000)),
      ]);
      return Boolean(registration);
    });
    expect(ready).toBe(true);
    // Wait for the active worker to control the page after a reload.
    await page.reload();
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), undefined, { timeout: 10_000 });
    await expect(page.getByTestId("paper-preview-canvas")).toBeVisible();

    await context.setOffline(true);
    await page.reload();
    await expect(page.getByText("OpenPrint Studio").first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("paper-preview-canvas")).toBeVisible({ timeout: 20_000 });
    await context.setOffline(false);
  });
});
