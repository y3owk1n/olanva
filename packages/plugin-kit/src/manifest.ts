import semver from "semver";
import { z } from "zod";
import { kitVersion } from "./version.js";

// What a package.json's olanva field declares, read before anything runs
// (B201). Fields a newer kit adds are dropped here, so a newer plugin never breaks an older host
// on a field alone (B236).
export const manifestSchema = z.object({
  // The kit versions it works with, such as ^0.1.0. Plugins installed before kit ranges have none.
  kit: z
    .string()
    .refine((r) => semver.validRange(r) !== null, "a semver range, such as ^0.1.0")
    .optional(),
  // Where its newest file always is, such as the latest release on GitHub. Looked at daily (B289).
  updates: z
    .url({ protocol: /^https$/ })
    .max(2000)
    .optional(),
  // Where its code can be read. Its maker's word, as what runs is the file that was added (B357).
  source: z
    .url({ protocol: /^https$/ })
    .max(2000)
    .optional(),
  modules: z
    .array(
      z.object({
        kind: z.enum(["destination", "source"]),
        name: z.string().regex(/^[a-z][a-z0-9-]{1,62}$/, "lowercase letters, digits and -"),
        title: z.string().min(1).max(100),
        hosts: z
          .array(
            z
              .string()
              .regex(/^(\*\.)?[a-z0-9.-]+$/i, "a host name such as api.example.com")
              .max(253),
          )
          .max(50),
        purposes: z.array(z.string().min(1).max(40)).max(10),
        // Setting keys that hold an address of the person's own, such as their server. It may send there too (D42).
        hostSettings: z.array(z.string().min(1).max(60)).max(5).optional(),
        // It asks to see who a person is: their email, phone, name and address (D42).
        personal: z.boolean().optional(),
        // Where its browser part is in the package, when it has one.
        browser: z.string().min(1).max(200).optional(),
      }),
    )
    .min(1)
    .max(20),
});
export type Manifest = z.infer<typeof manifestSchema>;

// Why this kit can't run a plugin that names the range, or nothing when it can (B236).
export function kitMismatch(range: string | undefined): string | undefined {
  if (range === undefined || semver.satisfies(kitVersion, range)) return undefined;
  return `it works with plugin kit ${range}, and this Olanva has ${kitVersion}`;
}
