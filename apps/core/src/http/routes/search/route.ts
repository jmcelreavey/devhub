import fs from "node:fs";
import path from "node:path";
import { search } from "../../../../../../packages/shared/actions/search";
import { searchDateBounds } from "../../../../../../packages/shared/search-date-range";
import { lexicalSearchNotes } from "../../../../../../packages/shared/notes-search/lexical.ts";
import { withErrorHandler } from "../../../lib/api-utils";
import { getVaultStorage, parseVaultId } from "../../../lib/vault/vault-registry";
import type { TextSearchResult } from "../../../../../../packages/shared/vault/vault-storage";

export const GET = withErrorHandler(async (req: Request) => {
  const params = new URL(req.url).searchParams;
  const q = params.get("q");
  if (!q) return Response.json({ error: "Query parameter 'q' required" }, { status: 400 });

  const prefix = params.get("prefix") ?? "";
  const mode = params.get("mode");
  const vaultId = parseVaultId(params.get("vault"));

  const parsed = search.input.safeParse({
    query: q, prefix, vault: vaultId,
    mode: mode === "semantic" || mode === "ranked" || mode === "lexical" ? "semantic" : "text",
    from: params.get("from") ?? undefined,
    to: params.get("to") ?? undefined,
  });
  if (!parsed.success) {
    return Response.json({ error: parsed.error.issues.map((issue) => issue.message).join("; ") }, { status: 400 });
  }
  return await search.handler(parsed.data, { execute: async () => {
    const { from, to } = parsed.data;
    const { since, before } = searchDateBounds(parsed.data);
    const storage = getVaultStorage(vaultId);
    const includePath = (relativePath: string): boolean => {
      if (prefix && !relativePath.startsWith(prefix)) return false;
      if (since === undefined && before === undefined) return true;
      try {
        const modified = fs.statSync(path.join(storage.root, relativePath)).mtimeMs;
        return (since === undefined || modified >= since) && (before === undefined || modified < before);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
        throw error;
      }
    };
    // mode=semantic kept as alias — implementation is lexical TF-IDF, not embeddings.
    if ((mode === "semantic" || mode === "ranked" || mode === "lexical") && vaultId === "notes") {
      const filtered = lexicalSearchNotes(storage.root, q, { includeTldraw: true, includePath });
      return Response.json({
        query: q,
        from, to,
        vault: vaultId,
        mode: "semantic",
        ranking: "lexical-tfidf",
        total: filtered.length,
        files: filtered.map((r) => ({
          path: r.path,
          score: r.score,
          matches: [{ line: 1, text: r.preview }],
          tags: r.tags,
        })),
      });
    }

    const results = storage.search(q, { includePath });

    const grouped: Record<string, Array<(typeof results)[number]>> = {};
    for (const r of results) {
      if (!grouped[r.path]) grouped[r.path] = [];
      grouped[r.path].push(r);
    }

    const files =
      vaultId === "docs"
        ? Object.entries(grouped).map(([path, matches]) => {
            const docMatches = matches as TextSearchResult[];
            return {
              path,
              matches: docMatches.map((m) => ({ line: m.line, text: m.text })),
              score:
                docMatches.reduce((sum, m) => sum + m.score, 0) +
                (docMatches[0]?.line === 1 ? 50 : 0),
            };
          })
        : Object.entries(grouped).map(([path, matches]) => ({
            path,
            matches,
            score: matches.length * 10 + (matches[0]?.line === 1 ? 50 : 0),
          }));

    files.sort((a, b) => b.score - a.score);

    return Response.json({
      query: q,
      from, to,
      vault: vaultId,
      total: results.length,
      files,
    });
  } }) as Response;
}, "search");
