import { expect, test } from "@playwright/test";
import path from "node:path";

const fixture = (name: string) => path.resolve(process.cwd(), "../../fixtures", name);

test.describe("Mobile experience", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("uploads a picture from the mobile flow, previews it, prints it and finds it in history", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByTestId("connection-pill")).toContainText("Emulator (simulated)");
    await expect(page.getByTestId("mnav-images")).toBeVisible();

    await page.getByTestId("mnav-images").click();
    await expect(page.getByTestId("images-add-mobile")).toBeVisible();
    await page.getByTestId("images-file-input").setInputFiles(fixture("sample.png"));

    // The previews appear without manually switching tabs; all three stages render.
    await expect(page.getByTestId("images-original-preview").locator("canvas")).toBeVisible();
    await expect(page.getByTestId("images-gray-preview").locator("canvas")).toBeVisible();
    await expect(page.getByTestId("images-final-preview").locator("canvas")).toBeVisible();

    // Sticky mobile CTA jumps to the print panel.
    await page.getByTestId("images-continue-print").click();
    await expect(page.getByTestId("print-button")).toBeVisible();
    await page.getByTestId("print-button").click();
    await expect(page.getByTestId("queue-list")).toContainText("Completed", { timeout: 30_000 });

    // Bottom nav "More" sheet → History.
    await page.getByTestId("mnav-more").click();
    await expect(page.getByTestId("mnav-sheet-history")).toBeVisible();
    await page.getByTestId("mnav-sheet-history").click();
    await expect(page.getByRole("heading", { name: "Print history" })).toBeVisible();
    await expect(page.locator("table")).toContainText("sample.png");
  });

  test("navigates via the More sheet and moves through Studio panels on a phone", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("mnav-more").click();
    await expect(page.getByTestId("mnav-sheet-settings")).toBeVisible();
    await page.getByTestId("mnav-sheet-settings").click();
    await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();

    await page.getByTestId("mnav-studio").click();
    await page.getByTestId("mobile-tab-left").click();
    await expect(page.getByTestId("add-block-heading")).toBeVisible();
    await page.getByTestId("add-block-heading").click();
    await page.getByTestId("mobile-tab-center").click();
    await expect(page.getByTestId("studio-continue-print")).toBeVisible();
    await page.getByTestId("studio-continue-print").click();
    await expect(page.getByTestId("print-button")).toBeVisible();
    await expect(page.getByTestId("mobile-tab-right")).toHaveAttribute("aria-selected", "true");
  });
});
