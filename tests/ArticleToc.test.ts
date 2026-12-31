/**
 * [INPUT]: extractDocumentToc, resolveActiveTocIndex, stepTocHeading, and appShortcuts helpers.
 * [OUTPUT]: verifies article TOC extraction (including duplicate headings & depth normalization), active section tracking, heading stepping, and customizable in-app shortcut resolution/conflict/patch logic, Space key capture, and selection-scoped combo precedence.
 * [POS]: Unit test suite for #127.
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { describe, expect, test } from "nsh/test";
import { TextView } from "nsh/base";
import {
  extractDocumentToc,
  resolveActiveTocIndex,
  stepTocHeading,
} from "../src/utils/articleToc";
import {
  areAppShortcutsAtDefault,
  buildAppShortcutsPatch,
  findAppShortcutConflict,
  isReadingShortcutCombo,
  isSelectionShortcutCombo,
  keyEventToAppShortcut,
  resolveAppShortcuts,
} from "../src/utils/appShortcuts";

describe("articleToc", () => {
  test("extracts nested headings with normalized depth and distinct ranges for duplicates", () => {
    const md = [
      "## Overview",
      "",
      "Intro paragraph.",
      "",
      "### Details",
      "",
      "Body text about details.",
      "",
      "### Details",
      "",
      "Second details section.",
      "",
      "#### Deep",
      "",
      "Wrap up.",
    ].join("\n");

    const doc = TextView.parse(md);
    const toc = extractDocumentToc(doc);
    expect(toc.length).toBe(4);
    expect(toc.map((h) => h.text)).toEqual(["Overview", "Details", "Details", "Deep"]);
    expect(toc.map((h) => h.depth)).toEqual([0, 1, 1, 2]);
    // Duplicate headings must resolve to strictly advancing ranges.
    expect(toc[2].start).toBeGreaterThan(toc[1].start);
    expect(toc[3].start).toBeGreaterThan(toc[2].start);
    expect(toc[0].ratio).toBe(0);
    expect(toc[3].ratio).toBeGreaterThan(toc[2].ratio);
  });

  test("resolves active section and steps cleanly within bounds", () => {
    const headings = [
      { id: "0", level: 2, depth: 0, text: "A", start: 0, end: 1, ratio: 0 },
      { id: "1", level: 2, depth: 0, text: "B", start: 50, end: 51, ratio: 0.5 },
      { id: "2", level: 2, depth: 0, text: "C", start: 90, end: 91, ratio: 0.9 },
    ];
    expect(resolveActiveTocIndex([], 0.5)).toBe(-1);
    expect(resolveActiveTocIndex(headings, 0.1)).toBe(0);
    expect(resolveActiveTocIndex(headings, 0.5)).toBe(1);
    expect(resolveActiveTocIndex(headings, 0.95)).toBe(2);
    expect(resolveActiveTocIndex(headings, 0.1, 2)).toBe(2);
    expect(stepTocHeading(headings, 0, 1)?.index).toBe(1);
    expect(stepTocHeading(headings, 0, -1)?.index).toBe(0);
    expect(stepTocHeading(headings, 2, 1)?.index).toBe(2);
  });
});

describe("appShortcuts", () => {
  test("resolves defaults, patches overrides, and deletes reset entries", () => {
    expect(areAppShortcutsAtDefault({})).toBe(true);
    const patch = buildAppShortcutsPatch({}, { toggleToc: "g", prevHeading: "alt+up" });
    expect(patch.appShortcuts).toEqual({ toggleToc: "g" });
    expect(areAppShortcutsAtDefault({ appShortcuts: patch.appShortcuts })).toBe(false);
    const resolved = resolveAppShortcuts({ appShortcuts: patch.appShortcuts });
    expect(resolved.toggleToc).toBe("g");
    expect(resolved.prevHeading).toBe("alt+up");
    const cleared = buildAppShortcutsPatch({ appShortcuts: patch.appShortcuts }, { toggleToc: "shift+o" });
    expect(cleared.appShortcuts).toEqual({});
  });

  test("detects conflicts within same scope and allows selection-scoped sharing", () => {
    const resolved = resolveAppShortcuts({});
    expect(findAppShortcutConflict(resolved, "toggleToc", "s")).toBe("toggleBookmark");
    expect(findAppShortcutConflict(resolved, "selectionNote", "s")).toBe(null);
    expect(findAppShortcutConflict(resolved, "selectionNote", "h")).toBe("selectionHighlight");
    expect(isSelectionShortcutCombo(resolved, "h")).toBe(true);
    expect(isSelectionShortcutCombo(resolved, "n")).toBe(true);
    expect(isSelectionShortcutCombo(resolved, "s")).toBe(false);
    expect(isReadingShortcutCombo(resolved, "s")).toBe(true);
    expect(isReadingShortcutCombo(resolved, "h")).toBe(false);
  });

  test("captures single keys and modifier combos", () => {
    expect(keyEventToAppShortcut({
      key: " ",
      code: "Space",
      modifiers: { control: false, alt: false, shift: false, platform: false },
    } as any)).toEqual({
      kind: "shortcut",
      shortcut: "space",
    });
    expect(keyEventToAppShortcut({
      key: "g",
      modifiers: { control: false, alt: false, shift: false, platform: false },
    } as any)).toEqual({
      kind: "shortcut",
      shortcut: "g",
    });
    expect(keyEventToAppShortcut({
      key: "ArrowUp",
      modifiers: { control: false, alt: true, shift: false, platform: false },
    } as any)).toEqual({
      kind: "shortcut",
      shortcut: "alt+up",
    });
    expect(keyEventToAppShortcut({ key: "Escape" } as any)).toEqual({ kind: "cancel" });
    expect(keyEventToAppShortcut({ key: "Backspace" } as any)).toEqual({ kind: "clear" });
  });
});
