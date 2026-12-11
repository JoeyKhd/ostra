import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { CodeEditor } from "./code-editor";

const noop = () => undefined;

describe("CodeEditor", () => {
  it("uses a translucent selection highlight so mirror text stays legible and avoids a double focus border", () => {
    const html = renderToStaticMarkup(<CodeEditor label="Setup script" value={"set -euo pipefail\npnpm install"} onChange={noop} />);

    expect(html).toContain("selection:bg-teal/25");
    expect(html).not.toContain("selection:bg-line-2");
    expect(html).not.toContain("focus-within:border-faint");
    expect(html).toContain("focus-box");
  });
});
