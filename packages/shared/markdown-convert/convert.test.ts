import { describe, it, expect } from "vitest";
import { blocksToPortableMarkdown, blocksToText, textToBlocks } from "./index.ts";

function b(type: string, text: string, extra?: Record<string, unknown>): Record<string, unknown> {
  return {
    id: crypto.randomUUID(),
    type,
    props: { textColor: "default", backgroundColor: "default", textAlignment: "left", ...extra },
    content: [{ type: "text", text, styles: {} }],
    children: [],
  };
}

function bInline(type: string, content: unknown[], extra?: Record<string, unknown>): Record<string, unknown> {
  return {
    id: crypto.randomUUID(),
    type,
    props: { textColor: "default", backgroundColor: "default", textAlignment: "left", ...extra },
    content,
    children: [],
  };
}

describe("note media images", () => {
  it("round-trips pasted /api/notes-media images through markdown", () => {
    const url = `/api/notes-media/${"b".repeat(64)}.png`;
    const image = { id: "i", type: "image", props: { url, caption: "" }, children: [] };
    const md = blocksToText([image]);
    expect(md).toBe(`![](${url})`);
    const [back] = textToBlocks(md) as Array<{ type: string; props: { url: string } }>;
    expect(back?.type).toBe("image");
    expect(back?.props.url).toBe(url);
  });
});

describe("textToBlocks", () => {
  it("converts paragraphs", () => {
    const blocks = textToBlocks("hello\nworld") as Record<string, unknown>[];
    expect(blocks.length).toBe(2);
    expect(blocks[0].type).toBe("paragraph");
    expect(blocks[1].type).toBe("paragraph");
  });

  it("converts headings", () => {
    const blocks = textToBlocks("# H1\n## H2\n### H3") as Record<string, unknown>[];
    expect(blocks.length).toBe(3);
    expect(blocks[0].type).toBe("heading");
    const p0 = blocks[0].props as Record<string, unknown>;
    expect(p0.level).toBe(1);
    const p2 = blocks[2].props as Record<string, unknown>;
    expect(p2.level).toBe(3);
  });

  it("converts bullet lists", () => {
    const blocks = textToBlocks("- item one\n- item two") as Record<string, unknown>[];
    expect(blocks.length).toBe(2);
    expect(blocks[0].type).toBe("bulletListItem");
  });

  it("converts * bullet lists", () => {
    const blocks = textToBlocks("* star item") as Record<string, unknown>[];
    expect(blocks[0].type).toBe("bulletListItem");
  });

  it("converts numbered lists", () => {
    const blocks = textToBlocks("1. first\n2. second") as Record<string, unknown>[];
    expect(blocks.length).toBe(2);
    expect(blocks[0].type).toBe("numberedListItem");
  });

  it("converts toggle directives with child blocks", () => {
    const blocks = textToBlocks("::toggle Reference images\n![Before](garden/x/assets/a.png)\n- check this\n::end-toggle") as Record<string, unknown>[];
    expect(blocks).toHaveLength(1);
    expect(blocks[0].type).toBe("toggleListItem");
    const children = blocks[0].children as Record<string, unknown>[];
    expect(children.map((child) => child.type)).toEqual(["image", "bulletListItem"]);
  });

  it("converts checklists", () => {
    const blocks = textToBlocks("- [x] done\n- [ ] pending") as Record<string, unknown>[];
    expect(blocks[0].type).toBe("checkListItem");
    const p0 = blocks[0].props as Record<string, unknown>;
    expect(p0.checked).toBe(true);
    const p1 = blocks[1].props as Record<string, unknown>;
    expect(p1.checked).toBe(false);
  });

  it("converts code blocks", () => {
    const blocks = textToBlocks("```ts\nconst x = 1\n```") as Record<string, unknown>[];
    expect(blocks.length).toBe(1);
    expect(blocks[0].type).toBe("codeBlock");
    const p0 = blocks[0].props as Record<string, unknown>;
    expect(p0.language).toBe("ts");
    const c0 = blocks[0].content as Record<string, unknown>[];
    expect((c0[0] as { text: string }).text).toBe("const x = 1");
  });

  it("converts code blocks without language", () => {
    const blocks = textToBlocks("```\nplain code\n```") as Record<string, unknown>[];
    const p0 = blocks[0].props as Record<string, unknown>;
    expect(p0.language).toBe("plaintext");
  });

  it("produces empty paragraph for empty input", () => {
    const blocks = textToBlocks("") as Record<string, unknown>[];
    expect(blocks.length).toBe(1);
    expect(blocks[0].type).toBe("paragraph");
  });

  it("produces empty paragraph for whitespace-only input", () => {
    const blocks = textToBlocks("  \n\n  ") as Record<string, unknown>[];
    expect(blocks.length).toBe(1);
  });

  it("skips blank lines", () => {
    const blocks = textToBlocks("a\n\nb") as Record<string, unknown>[];
    expect(blocks.length).toBe(2);
  });

  it("converts horizontal rules", () => {
    const blocks = textToBlocks("---") as Record<string, unknown>[];
    expect(blocks.length).toBe(1);
    expect(blocks[0].type).toBe("divider");
  });

  it("converts image markdown to image blocks with API urls", () => {
    const blocks = textToBlocks("![Site photo](garden/bed/assets/photo-1.jpg)") as Record<
      string,
      unknown
    >[];
    expect(blocks.length).toBe(1);
    expect(blocks[0].type).toBe("image");
    const props = blocks[0].props as Record<string, unknown>;
    expect(props.caption).toBe("Site photo");
    expect(props.url).toBe("/api/notes-assets/garden/bed/assets/photo-1.jpg");
    expect(props.name).toBe("photo-1.jpg");
  });

  it("converts shared-checklist blocks", () => {
    const blocks = textToBlocks("::shared-checklist abc123 []") as Record<string, unknown>[];
    expect(blocks[0].type).toBe("sharedChecklist");
    expect((blocks[0].props as Record<string, unknown>).masterListId).toBe("abc123");
  });

  it("migrates legacy collection directive to sharedChecklist", () => {
    const blocks = textToBlocks("::collection abc123") as Record<string, unknown>[];
    expect(blocks[0].type).toBe("sharedChecklist");
    expect((blocks[0].props as Record<string, unknown>).masterListId).toBe("abc123");
  });

  it("converts *** horizontal rules", () => {
    const blocks = textToBlocks("***") as Record<string, unknown>[];
    expect(blocks[0].type).toBe("divider");
  });

  it("parses inline bold", () => {
    const blocks = textToBlocks("**bold text**") as Record<string, unknown>[];
    const content = blocks[0].content as Record<string, unknown>[];
    expect(content.length).toBe(1);
    expect(content[0]).toEqual({
      type: "text",
      text: "bold text",
      styles: { bold: true },
    });
  });

  it("parses inline code", () => {
    const blocks = textToBlocks("use `var` here") as Record<string, unknown>[];
    const content = blocks[0].content as Record<string, unknown>[];
    expect(content.length).toBe(3);
    expect(content[0]).toEqual({ type: "text", text: "use ", styles: {} });
    expect(content[1]).toEqual({ type: "text", text: "var", styles: { code: true } });
    expect(content[2]).toEqual({ type: "text", text: " here", styles: {} });
  });

  it("parses inline italic", () => {
    const blocks = textToBlocks("*emphasis*") as Record<string, unknown>[];
    const content = blocks[0].content as Record<string, unknown>[];
    expect(content[0]).toEqual({ type: "text", text: "emphasis", styles: { italic: true } });
  });

  it("parses inline strikethrough", () => {
    const blocks = textToBlocks("~~deleted~~") as Record<string, unknown>[];
    const content = blocks[0].content as Record<string, unknown>[];
    expect(content[0]).toEqual({ type: "text", text: "deleted", styles: { strike: true } });
  });

  it("parses inline links", () => {
    const blocks = textToBlocks("[click here](https://example.com)") as Record<string, unknown>[];
    const content = blocks[0].content as Record<string, unknown>[];
    expect(content[0]).toEqual({
      type: "link",
      href: "https://example.com",
      styles: {},
      content: [{ type: "text", text: "click here", styles: {} }],
    });
  });

  it("parses mixed inline styles in one line", () => {
    const blocks = textToBlocks("**bold** and `code` and *italic*") as Record<string, unknown>[];
    const content = blocks[0].content as Record<string, unknown>[];
    expect(content.length).toBe(5);
    expect(content[0]).toEqual({ type: "text", text: "bold", styles: { bold: true } });
    expect(content[1]).toEqual({ type: "text", text: " and ", styles: {} });
    expect(content[2]).toEqual({ type: "text", text: "code", styles: { code: true } });
    expect(content[3]).toEqual({ type: "text", text: " and ", styles: {} });
    expect(content[4]).toEqual({ type: "text", text: "italic", styles: { italic: true } });
  });

  it("parses inline styles in bullet items", () => {
    const blocks = textToBlocks("- **bold item**") as Record<string, unknown>[];
    const content = blocks[0].content as Record<string, unknown>[];
    expect(content[0]).toEqual({ type: "text", text: "bold item", styles: { bold: true } });
  });

  it("parses inline styles in headings", () => {
    const blocks = textToBlocks("# `code` heading") as Record<string, unknown>[];
    const content = blocks[0].content as Record<string, unknown>[];
    expect(content[0]).toEqual({ type: "text", text: "code", styles: { code: true } });
  });

  it("converts markdown tables", () => {
    const md = "| H1 | H2 |\n| --- | --- |\n| a | b |\n| c | d |";
    const blocks = textToBlocks(md) as Record<string, unknown>[];
    expect(blocks.length).toBe(1);
    expect(blocks[0].type).toBe("table");
    const content = blocks[0].content as Record<string, unknown>;
    expect(content.type).toBe("tableContent");
    const rows = content.rows as Record<string, unknown>[];
    expect(rows.length).toBe(3);
    const firstRowCells = rows[0].cells as Record<string, unknown>[][];
    expect(firstRowCells.length).toBe(2);
  });

  it("does not convert single-row pseudo-tables as tables", () => {
    const md = "| not a table |";
    const blocks = textToBlocks(md) as Record<string, unknown>[];
    expect(blocks[0].type).toBe("paragraph");
  });
});

describe("blocksToText", () => {
  it("renders paragraphs", () => {
    expect(blocksToText([b("paragraph", "hello")])).toBe("hello");
  });

  it("renders headings", () => {
    expect(blocksToText([b("heading", "Title", { level: 1 })])).toBe("# Title");
    expect(blocksToText([b("heading", "Sub", { level: 2 })])).toBe("## Sub");
    expect(blocksToText([b("heading", "Deep", { level: 3 })])).toBe("### Deep");
  });

  it("renders bullet lists", () => {
    expect(blocksToText([b("bulletListItem", "item")])).toBe("- item");
  });

  it("renders numbered lists", () => {
    expect(blocksToText([b("numberedListItem", "step")])).toBe("1. step");
  });

  it("renders checklists", () => {
    expect(blocksToText([b("checkListItem", "done", { checked: true })])).toBe("- [x] done");
    expect(blocksToText([b("checkListItem", "todo", { checked: false })])).toBe("- [ ] todo");
  });

  it("renders code blocks", () => {
    const block = {
      id: "x",
      type: "codeBlock",
      props: { language: "ts", textColor: "default", backgroundColor: "default", textAlignment: "left" },
      content: [{ type: "text", text: "const x = 1", styles: {} }],
      children: [],
    };
    expect(blocksToText([block])).toBe("```ts\nconst x = 1\n```");
  });

  it("renders bold inline styles", () => {
    const block = bInline("paragraph", [{ type: "text", text: "bold", styles: { bold: true } }]);
    expect(blocksToText([block])).toBe("**bold**");
  });

  it("renders italic inline styles", () => {
    const block = bInline("paragraph", [{ type: "text", text: "ital", styles: { italic: true } }]);
    expect(blocksToText([block])).toBe("*ital*");
  });

  it("renders code inline styles", () => {
    const block = bInline("paragraph", [{ type: "text", text: "x", styles: { code: true } }]);
    expect(blocksToText([block])).toBe("`x`");
  });

  it("renders strikethrough inline styles", () => {
    const block = bInline("paragraph", [{ type: "text", text: "old", styles: { strike: true } }]);
    expect(blocksToText([block])).toBe("~~old~~");
  });

  it("renders bold+italic inline styles", () => {
    const block = bInline("paragraph", [{ type: "text", text: "both", styles: { bold: true, italic: true } }]);
    expect(blocksToText([block])).toBe("***both***");
  });

  it("renders link inline elements", () => {
    const block = bInline("paragraph", [
      { type: "text", text: "see ", styles: {} },
      { type: "link", href: "https://example.com", content: [{ type: "text", text: "this", styles: {} }] },
    ]);
    expect(blocksToText([block])).toBe("see [this](https://example.com)");
  });

  it("renders dividers", () => {
    const block = { id: "x", type: "divider", props: { textColor: "default" }, children: [] };
    expect(blocksToText([block])).toBe("---");
  });

  it("renders image blocks as markdown with notes-relative paths", () => {
    const block = {
      id: "x",
      type: "image",
      props: {
        caption: "Site",
        url: "/api/notes-assets/garden/bed/assets/photo-1.jpg",
        name: "photo-1.jpg",
      },
      children: [],
    };
    expect(blocksToText([block])).toBe("![Site](garden/bed/assets/photo-1.jpg)");
  });

  it("round-trips image markdown", () => {
    const md = "![Before](garden/x/assets/a.png)";
    expect(blocksToText(textToBlocks(md) as Record<string, unknown>[])).toBe(md);
  });

  it("renders shared-checklist blocks", () => {
    const block = {
      id: "x",
      type: "sharedChecklist",
      props: { masterListId: "abc123", entriesJson: "[]" },
      children: [],
    };
    expect(blocksToText([block])).toBe("::shared-checklist abc123 []");
  });

  it("renders toggle list items as toggle directives", () => {
    const block = {
      id: "x",
      type: "toggleListItem",
      props: {},
      content: [{ type: "text", text: "Before you start", styles: {} }],
      children: [b("bulletListItem", "Wait for a dry day")],
    };
    expect(blocksToText([block])).toBe("::toggle Before you start\n- Wait for a dry day\n::end-toggle");
  });

  it("renders nested children indented", () => {
    const block = {
      id: "x",
      type: "paragraph",
      props: {},
      content: [{ type: "text", text: "parent", styles: {} }],
      children: [b("paragraph", "child")],
    };
    expect(blocksToText([block])).toBe("parent\n  child");
  });

  it("renders table blocks", () => {
    const tableBlock = {
      id: "x",
      type: "table",
      props: {},
      content: {
        type: "tableContent",
        columnWidths: [undefined, undefined],
        rows: [
          { cells: [[{ type: "text", text: "H1", styles: {} }], [{ type: "text", text: "H2", styles: {} }]] },
          { cells: [[{ type: "text", text: "a", styles: {} }], [{ type: "text", text: "b", styles: {} }]] },
        ],
      },
      children: [],
    };
    const result = blocksToText([tableBlock]);
    expect(result).toBe("| H1 | H2 |\n| --- | --- |\n| a | b |");
  });
});

describe("round-trip: text -> blocks -> text", () => {
  it("round-trips headings", () => {
    const md = "# Title\n## Sub";
    expect(blocksToText(textToBlocks(md))).toBe(md);
  });

  it("round-trips bullets", () => {
    const md = "- one\n- two";
    expect(blocksToText(textToBlocks(md))).toBe(md);
  });

  it("round-trips numbered lists", () => {
    const md = "1. first\n1. second";
    expect(blocksToText(textToBlocks(md))).toBe(md);
  });

  it("round-trips checklists", () => {
    const md = "- [x] done\n- [ ] pending";
    expect(blocksToText(textToBlocks(md))).toBe(md);
  });

  it("round-trips code blocks", () => {
    const md = "```ts\nconst x = 1\n```";
    expect(blocksToText(textToBlocks(md))).toBe(md);
  });

  it("round-trips mixed content", () => {
    const md = "# My Note\n\nA paragraph\n\n- item\n\n```js\nfoo()\n```";
    const result = blocksToText(textToBlocks(md));
    expect(result).toBe("# My Note\nA paragraph\n- item\n```js\nfoo()\n```");
  });

  it("round-trips inline bold", () => {
    const md = "**bold text**";
    expect(blocksToText(textToBlocks(md))).toBe(md);
  });

  it("round-trips inline code", () => {
    const md = "use `var` here";
    expect(blocksToText(textToBlocks(md))).toBe(md);
  });

  it("round-trips inline italic", () => {
    const md = "*emphasis*";
    expect(blocksToText(textToBlocks(md))).toBe(md);
  });

  it("round-trips inline links", () => {
    const md = "[click](https://example.com)";
    expect(blocksToText(textToBlocks(md))).toBe(md);
  });

  it("round-trips mixed inline", () => {
    const md = "**bold** and `code`";
    expect(blocksToText(textToBlocks(md))).toBe(md);
  });

  it("round-trips dividers", () => {
    const md = "before\n---\nafter";
    expect(blocksToText(textToBlocks(md))).toBe(md);
  });

  it("round-trips shared-checklist blocks", () => {
    const md = "before\n::shared-checklist abc123 []\nafter";
    expect(blocksToText(textToBlocks(md))).toBe(md);
  });

  it("round-trips tables", () => {
    const md = "| H1 | H2 |\n| --- | --- |\n| a | b |";
    expect(blocksToText(textToBlocks(md))).toBe(md);
  });

  it("round-trips a task-ref marker with a multi-word label", () => {
    const md = "::task-ref abc-123 2026-05-30 Chase the review";
    const blocks = textToBlocks(md) as Record<string, unknown>[];
    expect(blocks[0].type).toBe("taskRef");
    const props = blocks[0].props as Record<string, unknown>;
    expect(props.taskId).toBe("abc-123");
    expect(props.date).toBe("2026-05-30");
    expect(props.label).toBe("Chase the review");
    expect(blocksToText(blocks)).toBe(md);
  });

  it("round-trips a diagram embed marker", () => {
    const md = "::diagram diagrams/Architecture.json";
    const blocks = textToBlocks(md) as Record<string, unknown>[];
    expect(blocks[0].type).toBe("diagramEmbed");
    expect((blocks[0].props as Record<string, unknown>).path).toBe("diagrams/Architecture.json");
    expect(blocksToText(blocks)).toBe(md);
  });

  it("converts a mermaid fence into a mermaid block and back", () => {
    const md = "```mermaid\ngraph TD\n  A --> B\n```";
    const blocks = textToBlocks(md) as Record<string, unknown>[];
    expect(blocks[0].type).toBe("mermaid");
    expect((blocks[0].props as Record<string, unknown>).code).toBe("graph TD\n  A --> B");
    expect(blocksToText(blocks)).toBe(md);
  });

  it("treats a diagram-type fence as mermaid and restores the keyword", () => {
    const md = "```sequenceDiagram\nparticipant A as App\nA->>B: 1 · call (new)\n```";
    const blocks = textToBlocks(md) as Record<string, unknown>[];
    expect(blocks[0].type).toBe("mermaid");
    expect((blocks[0].props as Record<string, unknown>).code).toBe(
      "sequenceDiagram\nparticipant A as App\nA->>B: 1 · call (new)",
    );
    expect(blocksToText(blocks)).toBe(
      "```mermaid\nsequenceDiagram\nparticipant A as App\nA->>B: 1 · call (new)\n```",
    );
  });

  it("serializes a stored sequenceDiagram code block as a mermaid fence", () => {
    const block = bInline("codeBlock", [{ type: "text", text: "participant A as App", styles: {} }], {
      language: "sequenceDiagram",
    });
    expect(blocksToText([block])).toBe("```mermaid\nsequenceDiagram\nparticipant A as App\n```");
  });

  it("keeps non-mermaid code fences as code blocks", () => {
    const blocks = textToBlocks("```ts\nconst a = 1;\n```") as Record<string, unknown>[];
    expect(blocks[0].type).toBe("codeBlock");
  });

  it("round-trips a docs-style asset table (sync-engine excerpt)", () => {
    const md = [
      "| Asset           | Source In Repo         | Destination                     |",
      "| --------------- | ---------------------- | ------------------------------- |",
      "| Skills          | `skills/shared/`       | Local tool skill directories    |",
      "| MCP configs     | Shared MCP definitions | Tool-specific MCP config files  |",
    ].join("\n");
    const roundTripped = blocksToText(textToBlocks(md));
    expect(roundTripped).toContain("| Asset");
    expect(roundTripped).toContain("| Skills");
    expect(roundTripped).toContain("`skills/shared/`");
    expect(roundTripped.split("\n").filter((l) => l.startsWith("|")).length).toBeGreaterThanOrEqual(3);
  });
});


describe("blocksToPortableMarkdown", () => {
  it("renders toggles as HTML details/summary", () => {
    const block = {
      id: "x",
      type: "toggleListItem",
      props: {},
      content: [{ type: "text", text: "Before you start", styles: {} }],
      children: [b("bulletListItem", "Wait for a dry day")],
    };
    expect(blocksToPortableMarkdown([block])).toBe(
      "<details>\n<summary>Before you start</summary>\n\n- Wait for a dry day\n\n</details>",
    );
  });

  it("humanizes task-ref markers", () => {
    const block = {
      id: "x",
      type: "taskRef",
      props: {
        taskId: "cdc243c8-3352-488a-8d0f-deb465e8a5d5",
        date: "2026-07-31",
        label: "ABC-4484 Address Demo Jobs Feedback",
      },
      children: [],
    };
    expect(blocksToPortableMarkdown([block])).toBe(
      "*Task: ABC-4484 Address Demo Jobs Feedback*",
    );
  });

  it("emits wholly italic paragraphs as blockquotes with KaTeX textColor", () => {
    const block = bInline("paragraph", [
      { type: "text", text: "Not a blocker", styles: { italic: true, textColor: "green" } },
    ]);
    expect(blocksToPortableMarkdown([block])).toBe(
      "> $\\color{#4d6461}{\\textit{Not a blocker}}$",
    );
  });

  it("spaces paragraphs and keeps headings scannable", () => {
    const md = blocksToPortableMarkdown([
      b("heading", "Notes", { level: 2 }),
      b("paragraph", "First point"),
      bInline("paragraph", [{ type: "text", text: "Status", styles: { italic: true } }]),
    ]);
    expect(md).toBe("## Notes\n\nFirst point\n\n> *Status*");
  });

  it("keeps toggle paragraphs as paragraphs, lifting only italic status lines", () => {
    const block = {
      id: "x",
      type: "toggleListItem",
      props: {},
      content: [{ type: "text", text: "Feedback", styles: {} }],
      children: [
        b("paragraph", "(CS) Something broken"),
        bInline("paragraph", [
          { type: "text", text: "Not a blocker", styles: { italic: true, textColor: "green" } },
        ]),
      ],
    };
    expect(blocksToPortableMarkdown([block])).toBe(
      [
        "<details>",
        "<summary>Feedback</summary>",
        "",
        "(CS) Something broken",
        "",
        "> $\\color{#4d6461}{\\textit{Not a blocker}}$",
        "",
        "</details>",
      ].join("\n"),
    );
  });

  it("serializes a paragraph the same way in or out of a toggle", () => {
    const para = b("paragraph", "(CS) Upload spinner?");
    const loose = blocksToPortableMarkdown([para]);
    const nested = blocksToPortableMarkdown([
      {
        id: "x",
        type: "toggleListItem",
        props: {},
        content: [{ type: "text", text: "Feedback", styles: {} }],
        children: [para],
      },
    ]);
    expect(loose).toBe("(CS) Upload spinner?");
    expect(nested).toContain("\n\n(CS) Upload spinner?\n\n");
  });

  it("does not let a leading parenthesis change how later paragraphs render", () => {
    const children = [
      b("paragraph", "Currently showing a spinner while we process."),
      b("paragraph", "Second thought."),
    ];
    const tagged = blocksToPortableMarkdown([
      {
        id: "x",
        type: "toggleListItem",
        props: {},
        content: [{ type: "text", text: "F", styles: {} }],
        children: [b("paragraph", "(CS) Upload spinner?"), ...children],
      },
    ]);
    const untagged = blocksToPortableMarkdown([
      {
        id: "x",
        type: "toggleListItem",
        props: {},
        content: [{ type: "text", text: "F", styles: {} }],
        children: [b("paragraph", "Upload spinner?"), ...children],
      },
    ]);
    // The only difference between the two should be the leading "(CS) ".
    expect(tagged.replace("(CS) ", "")).toBe(untagged);
    // No paragraph got demoted into a blockquote by the tag.
    expect(tagged).not.toContain("\n> ");
  });

  it("colors italic text and italic links without swallowing the URL", () => {
    const block = bInline("paragraph", [
      { type: "text", text: "Pointing to ", styles: { italic: true, textColor: "green" } },
      {
        type: "link",
        href: "https://www.example-org.com/terms",
        content: [
          { type: "text", text: "standard Demo T&Cs", styles: { italic: true, textColor: "green" } },
        ],
      },
    ]);
    expect(blocksToPortableMarkdown([block])).toBe(
      "> $\\color{#4d6461}{\\textit{Pointing to }}$[$\\color{#4d6461}{\\textit{standard Demo T\\&Cs}}$](https://www.example-org.com/terms)",
    );
  });

  it("preserves nested bullets under toggles", () => {
    const block = {
      id: "x",
      type: "toggleListItem",
      props: {},
      content: [{ type: "text", text: "Feedback", styles: {} }],
      children: [
        b("paragraph", "(For UX) Masthead?"),
        b("bulletListItem", "Clicking Demo | Jobs goes home"),
        bInline("paragraph", [{ type: "text", text: "Not a blocker", styles: { italic: true } }]),
      ],
    };
    const md = blocksToPortableMarkdown([block]);
    expect(md).toContain("(For UX) Masthead?");
    expect(md).toContain("- Clicking Demo | Jobs goes home");
    expect(md).toContain("> *Not a blocker*");
  });

  it("exports red/orange status colors via KaTeX for gist preview", () => {
    const md = blocksToPortableMarkdown([
      bInline("paragraph", [
        { type: "text", text: "Blocked on auth", styles: { italic: true, textColor: "red" } },
      ]),
      bInline("paragraph", [
        { type: "text", text: "At risk — timeline", styles: { italic: true, textColor: "orange" } },
      ]),
      b("paragraph", "Plain follow-up"),
    ]);
    expect(md).toBe(
      [
        "> $\\color{#e03e3e}{\\textit{Blocked on auth}}$",
        "",
        "> $\\color{#d9730d}{\\textit{At risk — timeline}}$",
        "",
        "Plain follow-up",
      ].join("\n"),
    );
  });

  it("applies block-level textColor when inline has none", () => {
    const block = {
      id: "x",
      type: "paragraph",
      props: { textColor: "blue", backgroundColor: "default", textAlignment: "left" },
      content: [{ type: "text", text: "Needs review", styles: {} }],
      children: [],
    };
    expect(blocksToPortableMarkdown([block])).toBe(
      "$\\color{#0b6e99}{\\textsf{Needs review}}$",
    );
  });

  it("does not emit KaTeX colors in DevHub round-trip markdown", () => {
    const block = bInline("paragraph", [
      { type: "text", text: "Blocked", styles: { italic: true, textColor: "red" } },
    ]);
    expect(blocksToText([block])).toBe("*Blocked*");
  });

  it("does not change DevHub round-trip toggle directives", () => {
    const block = {
      id: "x",
      type: "toggleListItem",
      props: {},
      content: [{ type: "text", text: "Before you start", styles: {} }],
      children: [b("bulletListItem", "Wait for a dry day")],
    };
    expect(blocksToText([block])).toBe(
      "::toggle Before you start\n- Wait for a dry day\n::end-toggle",
    );
  });

  it("keeps mixed list types tight and separates them from prose", () => {
    const md = blocksToPortableMarkdown([
      b("paragraph", "Intro"),
      b("bulletListItem", "one"),
      b("bulletListItem", "two"),
      b("paragraph", "Outro"),
    ]);
    expect(md).toBe("Intro\n\n- one\n- two\n\nOutro");
  });

  it("indents nested list children under their parent item", () => {
    const md = blocksToPortableMarkdown([
      {
        id: "x",
        type: "bulletListItem",
        props: {},
        content: [{ type: "text", text: "parent", styles: {} }],
        children: [b("bulletListItem", "child")],
      },
    ]);
    expect(md).toBe("- parent\n  - child");
  });

  it("renders checklist state", () => {
    const md = blocksToPortableMarkdown([
      { id: "a", type: "checkListItem", props: { checked: true }, content: [{ type: "text", text: "done", styles: {} }], children: [] },
      { id: "b", type: "checkListItem", props: { checked: false }, content: [{ type: "text", text: "todo", styles: {} }], children: [] },
    ]);
    expect(md).toBe("- [x] done\n- [ ] todo");
  });

  it("nests toggles inside toggles", () => {
    const md = blocksToPortableMarkdown([
      {
        id: "x",
        type: "toggleListItem",
        props: {},
        content: [{ type: "text", text: "Outer", styles: {} }],
        children: [
          {
            id: "y",
            type: "toggleListItem",
            props: {},
            content: [{ type: "text", text: "Inner", styles: {} }],
            children: [b("paragraph", "deep")],
          },
        ],
      },
    ]);
    expect(md).toContain("<summary>Outer</summary>");
    expect(md).toContain("<summary>Inner</summary>");
    expect(md).toContain("deep");
  });

  it("renders an empty toggle without a dangling blank body", () => {
    const md = blocksToPortableMarkdown([
      { id: "x", type: "toggleListItem", props: {}, content: [], children: [] },
    ]);
    expect(md).toBe("<details>\n<summary>Details</summary>\n\n</details>");
  });

  it("keeps code fences literal inside a toggle", () => {
    const md = blocksToPortableMarkdown([
      {
        id: "x",
        type: "toggleListItem",
        props: {},
        content: [{ type: "text", text: "Repro", styles: {} }],
        children: [
          { id: "c", type: "codeBlock", props: { language: "ts" }, content: [{ type: "text", text: "const a = 1;", styles: {} }], children: [] },
        ],
      },
    ]);
    expect(md).toContain("```ts\nconst a = 1;\n```");
  });

  it("drops empty paragraphs instead of emitting stray blank chunks", () => {
    const md = blocksToPortableMarkdown([
      b("paragraph", "A"),
      b("paragraph", "   "),
      b("paragraph", "B"),
    ]);
    expect(md).toBe("A\n\nB");
  });

  it("survives unknown block types and malformed blocks", () => {
    const md = blocksToPortableMarkdown([
      { id: "a", type: "someFutureBlock", props: {}, content: [{ type: "text", text: "kept", styles: {} }], children: [] },
      { id: "b", type: "paragraph" },
      {},
      b("paragraph", "after"),
    ] as unknown[]);
    expect(md).toBe("kept\n\nafter");
  });

  it("does not treat a partially italic paragraph as a quote", () => {
    const md = blocksToPortableMarkdown([
      bInline("paragraph", [
        { type: "text", text: "mostly plain ", styles: {} },
        { type: "text", text: "emphasis", styles: { italic: true } },
      ]),
    ]);
    expect(md).toBe("mostly plain *emphasis*");
  });

  it("escapes HTML in toggle summaries", () => {
    const block = {
      id: "x",
      type: "toggleListItem",
      props: {},
      content: [{ type: "text", text: "A <B> & C", styles: {} }],
      children: [],
    };
    expect(blocksToPortableMarkdown([block])).toContain(
      "<summary>A &lt;B&gt; &amp; C</summary>",
    );
  });
});

describe("scaffold list lines", () => {
  it("turns a bare \"- [ ]\" into a real empty checkbox, not a bullet reading [ ]", () => {
    const blocks = textToBlocks("- [ ]\n- [x]\n* [ ] star") as Array<{ type: string; props?: { checked?: boolean }; content?: unknown[] }>;
    expect(blocks.map((b) => b.type)).toEqual(["checkListItem", "checkListItem", "checkListItem"]);
    expect(blocks[1].props?.checked).toBe(true);
  });
  it("turns a bare \"- \" into an empty bullet, not a literal dash paragraph", () => {
    const blocks = textToBlocks("## Notes\n\n- \n") as Array<{ type: string }>;
    expect(blocks.map((b) => b.type)).toEqual(["heading", "bulletListItem"]);
  });
});

// Markdown is the format notes are stored in, so anything the editor can
// produce has to come back the same after a save. Ids are regenerated on parse.
describe("stored-note round trip", () => {
  const withoutIds = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(withoutIds)
      : value && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value)
              .filter(([key]) => key !== "id")
              .map(([key, entry]) => [key, withoutIds(entry)]),
          )
        : value;
  const roundTrip = (blocks: unknown[]) => withoutIds(textToBlocks(blocksToText(blocks)));
  const text = (value: string, styles: Record<string, boolean> = {}) => ({ type: "text", text: value, styles });

  it("keeps nested list items nested", () => {
    const blocks = [
      { ...b("bulletListItem", "Funnel"), children: [
        { ...b("bulletListItem", "Navigate to"), children: [b("bulletListItem", "Source"), b("paragraph", "a note under it")] },
        b("checkListItem", "SendGrid", { checked: true }),
      ] },
      b("bulletListItem", "Breakdown"),
    ];
    expect(roundTrip(blocks)).toEqual(withoutIds(blocks));
  });

  it("nests indented list items that an agent wrote by hand", () => {
    const blocks = textToBlocks("- parent\n    - child\n        - grandchild\n- sibling") as Array<{ children: Array<{ children: unknown[] }> }>;
    expect(blocks).toHaveLength(2);
    expect(blocks[0].children).toHaveLength(1);
    expect(blocks[0].children[0].children).toHaveLength(1);
  });

  it("keeps a code block nested under a list item, without its indentation", () => {
    const code = { ...b("codeBlock", "if (x) {\n  run();\n}", { language: "ts" }) };
    const blocks = [{ ...b("numberedListItem", "Step"), children: [code] }];
    expect(roundTrip(blocks)).toEqual(withoutIds(blocks));
  });

  it("keeps toggles nested inside toggles", () => {
    const blocks = [
      { ...b("toggleListItem", "Outer"), children: [{ ...b("toggleListItem", "Inner"), children: [b("paragraph", "deep")] }, b("paragraph", "after inner")] },
    ];
    expect(roundTrip(blocks)).toEqual(withoutIds(blocks));
  });

  it("keeps text that only looks like markdown as text", () => {
    const blocks = [
      b("paragraph", "-"),
      b("paragraph", "- not a bullet"),
      b("paragraph", "# not a heading"),
      b("paragraph", "1. not a list"),
      b("paragraph", "> not a quote"),
      b("paragraph", "---"),
      b("paragraph", "| not | a table |"),
      b("paragraph", "::toggle not a toggle"),
      b("paragraph", "2 * 3 * 4 and *.ts or `raw` and ~~x~~ and [label](url)"),
      b("paragraph", "C:\\path\\to and a trailing slash\\"),
      b("bulletListItem", "[ ] not a checkbox"),
    ];
    expect(roundTrip(blocks)).toEqual(withoutIds(blocks));
  });

  it("keeps quotes, deep headings and empty headings", () => {
    const blocks = [b("quote", "said"), b("heading", "Deep", { level: 5 }), bInline("heading", [text("")], { level: 2 })];
    expect(roundTrip(blocks)).toEqual(withoutIds(blocks));
  });

  it("keeps a line break inside a block", () => {
    const blocks = [b("paragraph", "first line\nsecond line"), b("bulletListItem", "a\nb")];
    expect(blocksToText(blocks)).toBe("first line\\\nsecond line\n- a\\\nb");
    expect(roundTrip(blocks)).toEqual(withoutIds(blocks));
  });

  it("keeps code spans that contain backticks or end in a backslash", () => {
    const blocks = [
      bInline("paragraph", [text("run "), text("echo `date`", { code: true }), text(" then "), text("C:\\", { code: true }), text(".")]),
    ];
    expect(roundTrip(blocks)).toEqual(withoutIds(blocks));
  });

  it("keeps a code block that contains a fence", () => {
    const blocks = [b("codeBlock", "```js\nnested\n```", { language: "markdown" })];
    expect(roundTrip(blocks)).toEqual(withoutIds(blocks));
  });

  it("wraps emphasis around a whole run and reads it back, code and links included", () => {
    const content = [
      text("see ", { bold: true }),
      text("foo()", { bold: true, code: true }),
      text(" in ", { bold: true }),
      { type: "link", href: "https://example.test/a", styles: {}, content: [text("[HOLD] the docs", { bold: true })] },
    ];
    const blocks = [bInline("paragraph", content)];
    expect(blocksToText(blocks)).toBe("**see `foo()` in [\\[HOLD\\] the docs](https://example.test/a)**");
    expect(roundTrip(blocks)).toEqual(withoutIds(blocks));
  });

  it("keeps a pipe inside a table cell", () => {
    const table = textToBlocks("| a | b |\n| --- | --- |\n| x \\| y | z |") as Array<{ content: { rows: Array<{ cells: Array<Array<{ text: string }>> }> } }>;
    expect(table[0].content.rows[1].cells.map((cell) => cell[0].text)).toEqual(["x | y", "z"]);
  });
});
