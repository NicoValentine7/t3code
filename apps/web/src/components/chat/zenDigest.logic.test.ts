import { describe, expect, it } from "vite-plus/test";

import {
  extractZenDigest,
  fileLabelForHref,
  isFileHref,
  zenFileLinksMarkdown,
} from "./zenDigest.logic";

describe("extractZenDigest", () => {
  it("keeps a short message whole", () => {
    const digest = extractZenDigest("修正して push したで");
    expect(digest.lead).toBe("修正して push したで");
    expect(digest.truncated).toBe(false);
  });

  it("takes the first heading and the paragraph under it verbatim", () => {
    const text = "## 結論\n\nテストは全部通った\n型も通った\n\n## 詳細\n\n長い説明";
    const digest = extractZenDigest(text);
    expect(digest.lead).toBe("## 結論\n\nテストは全部通った\n型も通った");
    expect(digest.truncated).toBe(true);
  });

  it("caps a long first paragraph at three lines", () => {
    const digest = extractZenDigest("1\n2\n3\n4\n5");
    expect(digest.lead).toBe("1\n2\n3");
    expect(digest.truncated).toBe(true);
  });

  it("skips a leading code fence for the lead", () => {
    const digest = extractZenDigest("```sh\nls\n\nmore\n```\n\n本文");
    expect(digest.lead).toBe("本文");
  });

  it("collects file links, inline code paths and images, not web links", () => {
    const text = [
      "[ChatView.tsx:42](/repo/apps/web/src/ChatView.tsx:42) を直した",
      "設定は `~/.config/app.json` にある",
      "[docs](https://example.com) も参照",
      "![light](/tmp/shot-light.png)",
      "[同じ](/repo/apps/web/src/ChatView.tsx:42)",
      "```",
      "[コード内](/ignored/in/fence.ts)",
      "```",
    ].join("\n");
    const digest = extractZenDigest(text);
    expect(digest.files).toEqual([
      { label: "ChatView.tsx", href: "/repo/apps/web/src/ChatView.tsx:42" },
      { label: "app.json", href: "~/.config/app.json" },
    ]);
    expect(digest.images).toEqual([{ alt: "light", src: "/tmp/shot-light.png" }]);
  });

  it("reads angle-bracket links with spaces", () => {
    const digest = extractZenDigest("[a](</Users/me/My Files/a b.md>)");
    expect(digest.files).toEqual([{ label: "a b.md", href: "/Users/me/My Files/a b.md" }]);
  });
});

describe("file href helpers", () => {
  it("recognises file targets", () => {
    expect(isFileHref("/abs/path.ts")).toBe(true);
    expect(isFileHref("file:///abs/path.ts")).toBe(true);
    expect(isFileHref("~/notes.md")).toBe(true);
    expect(isFileHref("C:\\work\\a.ts")).toBe(true);
    expect(isFileHref("https://example.com")).toBe(false);
    expect(isFileHref("//cdn.example.com/x.js")).toBe(false);
    expect(isFileHref("#anchor")).toBe(false);
  });

  it("labels a file by its name without the line suffix", () => {
    expect(fileLabelForHref("/a/b/c.ts:10:2")).toBe("c.ts");
    expect(fileLabelForHref("file:///a/My%20Doc.md")).toBe("My Doc.md");
  });

  it("writes markdown links that survive spaces", () => {
    expect(
      zenFileLinksMarkdown([
        { label: "a.ts", href: "/x/a.ts" },
        { label: "b c.md", href: "/x/b c.md" },
      ]),
    ).toBe("[a.ts](/x/a.ts) [b c.md](</x/b c.md>)");
  });
});
