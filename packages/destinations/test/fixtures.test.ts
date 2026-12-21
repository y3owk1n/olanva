import { expect, test } from "vitest";
import { catalogue, fixtures, prepare, type RoutedEvent } from "../src/index.js";

// Through the platform step, so expected payloads show fields as the vendor gets them (D14).
test("B39 every module's map returns the payload its fixtures expect", async () => {
  for (const [name, module] of Object.entries(catalogue)) {
    // A warehouse maps nothing. Its rows are tested where they land (B100).
    if (module.warehouse || module.audience) continue;
    const cases = fixtures[name] ?? [];
    expect(cases.length, `${name} has fixtures`).toBeGreaterThan(0);
    for (const f of cases) {
      const settings = module.settings.parse(f.settings);
      const p = await prepare(module, f.event as RoutedEvent, settings, f.country ? { country: f.country } : {});
      if (f.expected === null) expect(p, `${name}: ${f.name}`).toHaveProperty("skip");
      else expect(p, `${name}: ${f.name}`).toEqual({ payload: f.expected, issues: [] });
    }
  }
});
