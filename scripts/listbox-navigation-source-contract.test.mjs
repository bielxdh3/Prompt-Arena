import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const component = readFileSync(new URL("../src/accessible-listbox.tsx", import.meta.url), "utf8");

describe("accessible listbox keyboard wiring", () => {
  it("passes the committed selection from the trigger handler into the closed transition", () => {
    const triggerHandler = component.match(/function handleTriggerKeyDown[\s\S]*?\n  }/)?.[0];
    expect(triggerHandler).toMatch(/listboxNavigation\(\{[^}]*selectedIndex/);
  });

  it("routes Escape through close-and-focus without committing an option", () => {
    const optionHandler = component.match(/function handleOptionKeyDown[\s\S]*?\n  }/)?.[0];
    const closeAndFocus = component.match(/function closeAndFocusTrigger[\s\S]*?\n  }/)?.[0];
    const closeMenu = component.match(/function closeMenu[\s\S]*?\n  }/)?.[0];
    expect(optionHandler).toContain('if (transition.action === "select") selectOption(transition.index)');
    expect(optionHandler).toContain('if (transition.action === "close") closeAndFocusTrigger()');
    expect(optionHandler?.match(/selectOption\(/gu) ?? []).toHaveLength(1);
    expect(closeAndFocus).toMatch(/closeMenu\(\)/);
    expect(closeMenu).toMatch(/focusTrigger = true/);
    expect(closeMenu).toMatch(/if \(focusTrigger\) triggerRef\.current\?\.focus\(\)/);
  });
});
