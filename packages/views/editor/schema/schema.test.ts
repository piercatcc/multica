import { afterEach, describe, expect, it } from "vitest";
import { Editor, getSchema } from "@tiptap/core";
import type { Schema } from "@tiptap/pm/model";
import { createEditorExtensions } from "../extensions";
import { createMarkdownSchemaExtensions } from ".";
import { createDocumentCodec } from "./codec";

const editorExtensions = () =>
  createEditorExtensions({
    placeholder: "",
    enableSlashCommands: false,
    onUploadFileRef: { current: undefined },
  });

function describeSchema(schema: Schema) {
  const nodes = Object.fromEntries(
    Object.entries(schema.nodes).map(([name, type]) => [
      name,
      { attrs: Object.keys(type.spec.attrs ?? {}).sort(), group: type.spec.group ?? null, content: type.spec.content ?? null },
    ]),
  );
  const marks = Object.fromEntries(
    Object.entries(schema.marks).map(([name, type]) => [
      name,
      { attrs: Object.keys(type.spec.attrs ?? {}).sort(), inclusive: type.spec.inclusive ?? null },
    ]),
  );
  return { nodes, marks };
}

let editor: Editor | null = null;
afterEach(() => {
  editor?.destroy();
  editor = null;
  document.body.innerHTML = "";
});

describe("schema-only extensions", () => {
  it("describe the same schema as the editor", () => {
    expect(describeSchema(getSchema(createMarkdownSchemaExtensions()))).toEqual(
      describeSchema(getSchema(editorExtensions())),
    );
  });

  it("serialize Markdown the way the editor does", () => {
    const markdown = [
      "# Title",
      "",
      "Some **bold** and ==highlight== with [@Ada](mention://member/u1) and [MUL-1](mention://issue/i1).",
      "",
      "- [ ] task",
      "- [x] done",
      "",
      "1. one",
      "   1. nested",
      "",
      "```ts title=\"x\"",
      "const a = 1;",
      "```",
      "",
      "$$",
      "e=mc^2",
      "$$",
      "",
      "| a | b |",
      "| --- | --- |",
      "| 1 | 2 |",
      "",
      "![alt](https://example.com/a.png)",
      "",
      '<img src="https://example.com/b.png" alt="resized" title="Caption" width="480" />',
      "",
      "> [!TIP]",
      "> Use `/callout` to highlight notes.",
      "",
      "<details>",
      "<summary>Migration steps</summary>",
      "",
      "1. Backup database",
      "2. Run migration",
      "",
      "</details>",
      "",
      "!file[report.pdf](https://example.com/report.pdf)",
    ].join("\n");
    const element = document.createElement("div");
    document.body.appendChild(element);
    editor = new Editor({ element, extensions: editorExtensions() });
    const codec = createDocumentCodec();
    editor.commands.setContent(codec.parse(markdown));
    expect(codec.serialize(codec.parse(markdown))).toBe(editor.getMarkdown().trim());
  });
});

describe("document codec", () => {
  const codec = createDocumentCodec();

  it("round-trips Markdown through a schema-checked ProseMirror document", () => {
    const markdown = "# Plan\n\nFirst paragraph.\n\n- a\n- b";
    const doc = codec.toNode(codec.parse(markdown));
    doc.check();
    expect(codec.serialize(doc.toJSON())).toBe(markdown);
  });

  it("saves a final list without extra blank paragraphs after editing", () => {
    editor = new Editor({ extensions: editorExtensions() });
    for (const markdown of ["Intro\n\n- a", "Intro\n\n- a\n- b"]) {
      editor.commands.setContent(codec.parse(markdown));
      expect(editor.getMarkdown().trim()).toBe(markdown);
    }
  });

  it.each([
    ["ordered", "8. **Keep**:\n   - a\n   - b\n\n   **Drop**:\n   - c\n\n   Closing note."],
    ["bullet", "- a\n- b:\n  - x\n  - y\n\n  [tag]"],
  ])("keeps a %s item's paragraph after a nested list stable across saves", (_kind, markdown) => {
    const saved = codec.serialize(codec.parse(markdown));
    expect(codec.serialize(codec.parse(saved))).toBe(saved);
    expect(saved).not.toMatch(/^ {4,}\S/m);
    expect(JSON.stringify(codec.parse(markdown))).not.toMatch(/"text":" /);
  });

  it.each([
    ["paragraph", "Intro\n!file[doc.pdf](/uploads/doc.pdf)\n**After**", false],
    ["tight bullet list", "- Deliverable\n  !file[doc.pdf](/uploads/doc.pdf)\n  - nested\n- Next", true],
    ["compact ordered list", "1. Deliverable\n   !file[doc.pdf](/uploads/doc.pdf)\n2. Next", true],
  ])("round-trips file cards in a %s idempotently", (_kind, markdown, inList) => {
    const first = codec.parse(markdown);
    const saved = codec.serialize(first);
    const second = codec.parse(saved);
    expect(codec.serialize(second)).toBe(saved);
    expect(saved).toContain("!file[doc.pdf](/uploads/doc.pdf)");
    if (inList) {
      for (const doc of [first, second]) {
        const card = doc.content?.[0]?.content?.[0]?.content?.find((n) => n.type === "fileCard");
        expect(card?.attrs).toMatchObject({ filename: "doc.pdf", href: "/uploads/doc.pdf" });
      }
    }
  });

  it("keeps an empty document editable", () => {
    const doc = codec.toNode(codec.parse(""));
    expect(doc.childCount).toBe(1);
    expect(doc.firstChild?.type.name).toBe("paragraph");
    expect(codec.serialize(doc.toJSON())).toBe("");
  });
});
