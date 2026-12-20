import { expect, test } from "vitest";
import { catalogue, fixtures, type RoutedEvent } from "../src/index.js";

test("B39 every module's map returns the payload its fixtures expect", () => {
  for (const [name, module] of Object.entries(catalogue)) {
    const cases = fixtures[name] ?? [];
    expect(cases.length, `${name} has fixtures`).toBeGreaterThan(0);
    for (const f of cases) {
      const settings = module.settings.parse(f.settings);
      expect(module.map(f.event as RoutedEvent, settings), `${name}: ${f.name}`).toEqual(f.expected);
      if (f.expected !== null) expect(module.validate(f.expected), `${name}: ${f.name} validates`).toEqual([]);
    }
  }
});
