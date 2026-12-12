import { describe, expect, it } from "vitest";
import { detectReferencedGalleryConnectors } from "./referenced-connectors.ts";

describe("detectReferencedGalleryConnectors", () => {
  it("detects Figma, Google Docs, Google Drive, Notion, Sentry, Atlassian and other workspace URLs", () => {
    const found = detectReferencedGalleryConnectors([
      "Match [the header](https://www.figma.com/design/abc123/App-Header?node-id=1-2) and https://docs.google.com/document/d/doc_12345/edit.",
      "Also check <https://acme.notion.site/Spec-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa|Spec>, https://drive.google.com/file/d/file_999/view, and https://docs.google.com/spreadsheets/d/sheet_123/edit!",
      "Error trace: https://acme.sentry.io/issues/12345/ and https://acme.atlassian.net/wiki/spaces/ENG/pages/42",
      "Boards: https://app.asana.com/0/12345/67890, https://acme.monday.com/boards/999, https://us.posthog.com/project/1/insights/abc",
      "Infra: https://vercel.com/acme/web/deployments, https://dash.cloudflare.com/acc/workers, https://supabase.com/dashboard/project/abc, https://console.neon.tech/app/projects/xyz, https://dashboard.stripe.com/payments/pi_1",
    ]);

    expect(found.map((c) => c.slug)).toEqual([
      "figma",
      "google-docs",
      "notion",
      "google-drive",
      "sentry",
      "atlassian",
      "asana",
      "monday",
      "posthog",
      "vercel",
      "cloudflare",
      "supabase",
      "neon",
      "stripe",
    ]);
  });

  it("ignores marketing/docs pages, public preview domains, and the task's own ticket URL", () => {
    const found = detectReferencedGalleryConnectors(
      [
        "Own ticket: https://linear.app/acme/issue/ACM-42/fix-header",
        "Other linked Linear doc: https://linear.app/acme/document/arch-spec-123",
        "Public links: https://www.notion.so/pricing https://vercel.com/docs/functions https://my-app.vercel.app/preview https://docs.sentry.io/platforms/node https://www.figma.com/pricing https://github.com/JoeyKhd/ostra",
      ],
      { ignoreUrls: ["https://linear.app/acme/issue/ACM-42/fix-header"] },
    );

    expect(found.map((c) => c.slug)).toEqual(["linear"]);

    const selfOnly = detectReferencedGalleryConnectors(
      ["See https://linear.app/acme/issue/ACM-42/fix-header/"],
      { ignoreUrls: ["https://linear.app/acme/issue/ACM-42/fix-header"] },
    );
    expect(selfOnly).toEqual([]);
  });

  it("deduplicates repeated URLs for the same connector in first-seen order", () => {
    const found = detectReferencedGalleryConnectors([
      "https://www.figma.com/file/aaa/One https://figma.com/board/bbb/Two https://www.figma.com/design/ccc/Three",
    ]);
    expect(found.map((c) => c.slug)).toEqual(["figma"]);
  });
});
