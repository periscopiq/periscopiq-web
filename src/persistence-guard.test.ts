import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const sourceDirectory = fileURLToPath(new URL(".", import.meta.url));
const forbiddenIdentifiers = new Set([
  "localStorage",
  "sessionStorage",
  "indexedDB",
  "AsyncStorage",
  "cookie",
  "cookieStore",
  "storage",
  "Storage",
  "Cache",
  "caches",
  "CacheStorage",
  "StorageManager",
  "openDatabase",
  "showOpenFilePicker",
  "showSaveFilePicker",
  "showDirectoryPicker",
  "FileSystemHandle",
  "FileSystemFileHandle",
  "FileSystemDirectoryHandle",
  "FileSystemWritableFileStream",
]);

function findProductionFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return findProductionFiles(path);
    return entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")
      ? [path]
      : [];
  });
}

function findForbiddenPersistenceApis(source: string): string[] {
  const sourceFile = ts.createSourceFile(
    "source.ts",
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const findings = new Set<string>();

  function isDocumentReference(expression: ts.Expression): boolean {
    if (ts.isIdentifier(expression) && expression.text === "document") return true;
    if (
      ts.isPropertyAccessExpression(expression) &&
      expression.name.text === "document" &&
      ts.isIdentifier(expression.expression) &&
      ["window", "globalThis"].includes(expression.expression.text)
    ) {
      return true;
    }
    return false;
  }

  function isWindowReference(expression: ts.Expression): boolean {
    return (
      ts.isIdentifier(expression) &&
      ["window", "self", "globalThis"].includes(expression.text)
    );
  }

  function visit(node: ts.Node): void {
    if (ts.isIdentifier(node) && forbiddenIdentifiers.has(node.text)) {
      findings.add(node.text);
    }

    if (
      ts.isPropertyAccessExpression(node) &&
      forbiddenIdentifiers.has(node.name.text)
    ) {
      findings.add(node.name.text);
    }

    if (
      ts.isElementAccessExpression(node) &&
      node.argumentExpression &&
      ts.isStringLiteralLike(node.argumentExpression) &&
      forbiddenIdentifiers.has(node.argumentExpression.text)
    ) {
      findings.add(node.argumentExpression.text);
    }

    if (
      ts.isPropertyAccessExpression(node) &&
      isDocumentReference(node.expression) &&
      node.name.text === "cookie"
    ) {
      findings.add("document.cookie");
    }

    if (
      ts.isElementAccessExpression(node) &&
      isDocumentReference(node.expression) &&
      node.argumentExpression &&
      ts.isStringLiteralLike(node.argumentExpression) &&
      node.argumentExpression.text === "cookie"
    ) {
      findings.add("document.cookie");
    }

    if (
      (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
      isWindowReference(node.expression) &&
      ((ts.isPropertyAccessExpression(node) && node.name.text === "name") ||
        (ts.isElementAccessExpression(node) &&
          node.argumentExpression &&
          ts.isStringLiteralLike(node.argumentExpression) &&
          node.argumentExpression.text === "name"))
    ) {
      findings.add("window.name");
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return [...findings];
}

describe("production persistence API guard", () => {
  it("finds persistence APIs in planted code", () => {
    const plantedSnippet =
      'window.localStorage.setItem("key", "value"); sessionStorage.clear(); indexedDB.open("db"); AsyncStorage.setItem("key", "value"); document["cookie"] = "name=value"; cookieStore.set("key", "value"); navigator.storage.persist(); caches.open("cache"); showSaveFilePicker(); window.name = "state"; const { cookie: cookieValue } = document; openDatabase("db");';

    expect(findForbiddenPersistenceApis(plantedSnippet)).toEqual(
      expect.arrayContaining([
        "localStorage",
        "sessionStorage",
        "indexedDB",
        "AsyncStorage",
        "document.cookie",
        "cookie",
        "cookieStore",
        "storage",
        "caches",
        "showSaveFilePicker",
        "window.name",
        "openDatabase",
      ]),
    );
  });

  it("ignores comments and string literals", () => {
    expect(
      findForbiddenPersistenceApis(
        '// localStorage.setItem("key", "value");\nconst note = "document.cookie";',
      ),
    ).toEqual([]);
  });

  it("scans production src files and excludes test files", () => {
    const findings = findProductionFiles(sourceDirectory).flatMap((path) =>
      findForbiddenPersistenceApis(readFileSync(path, "utf8")).map(
        (api) => `${path}: ${api}`,
      ),
    );

    expect(findings).toEqual([]);
  });
});
