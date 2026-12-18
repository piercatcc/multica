/** Markdown and ProseMirror JSON conversion using the editor's schema.
 * Parsing HTML embedded in Markdown requires a DOM.
 */
import { createDocument, getSchema, type JSONContent } from "@tiptap/core";
import { MarkdownManager } from "@tiptap/markdown";
import type { Node as PMNode, Schema } from "@tiptap/pm/model";
import { preprocessMarkdown } from "../utils/preprocess";
import {
  MARKDOWN_CHUNK_THRESHOLD,
  parseMarkdownChunked,
} from "../utils/parse-markdown-chunked";
import {
  createMarkdownSchemaExtensions,
  createMarkedInstance,
  MARKDOWN_OPTIONS,
} from "./index";

export type { JSONContent };

export interface DocumentCodec {
  schema: Schema;
  /** Stored Markdown → ProseMirror JSON, with the editor's preprocessing. */
  parse(markdown: string): JSONContent;
  /** ProseMirror JSON → Markdown, normalized the way the editor saves it. */
  serialize(json: JSONContent): string;
  /** JSON → schema-checked node; content the schema rejects is dropped. */
  toNode(json: JSONContent): PMNode;
}

export function createDocumentCodec(opts: { cdnDomain?: string } = {}): DocumentCodec {
  const extensions = createMarkdownSchemaExtensions();
  const schema = getSchema(extensions);
  const manager = new MarkdownManager({ ...MARKDOWN_OPTIONS, marked: createMarkedInstance(), extensions });
  const cdnDomain = opts.cdnDomain ?? "";

  const parse = (markdown: string): JSONContent => {
    const source = preprocessMarkdown(markdown, { cdnDomain });
    if (!source.trim()) return { type: "doc", content: [{ type: "paragraph" }] };
    return source.length > MARKDOWN_CHUNK_THRESHOLD
      ? parseMarkdownChunked(manager, source)
      : manager.parse(source);
  };
  const toNode = (json: JSONContent): PMNode =>
    createDocument(json, schema, undefined, { errorOnInvalidContent: false });
  const serialize = (json: JSONContent): string => manager.serialize(json).trim();

  return { schema, parse, serialize, toNode };
}
