# Working on Olanva

Open source marketing attribution that also feeds your ad tools, self-hosted. In
alpha. Underneath it is a customer data platform, but never call it that to a
marketer (D41).

- **What it is and why:** `prd/product.md`, then `prd/decisions.md`. Names come
  from `prd/glossary.md`.
- **What it promises:** `prd/behaviours.md`. Each has a number, such as B251. A
  change in behaviour changes its line there, and its test names the number.
- **How it looks and sounds:** `docs/brand.md`. Read it before touching anything
  a person sees.
- **What we say about it:** `.agents/product-marketing.md`. Read it before writing
  a page, a post or a pitch.
- **Running it:** `CONTRIBUTING.md`. Where things are and go: `docs/development.md`.

## Rules that aren't obvious

- The marketer comes first. Correct, then easy, then more tools.
- The console uses shadcn parts from `components/ui`. Don't hand-roll one.
- A marketer picks an event from a list and never types its name.
- Amounts are kept as paid and changed to another currency only when read (D39).
- Never add amounts in two currencies.
- A new workspace table needs row-level security. Add `SELECT ol_isolate('its_name');` to its
  migration by hand.
- A migration must leave the version before it working, as that one runs until the new one starts. Take a
  column away a release after the code stops using it (D79).
- A report never reads an event's `body` for a time, an amount or a currency. `happened`, `paid`,
  `paid_in` and `cost` are columns of it (D74).
- Queries in one transaction run one after another. `Promise.all` on a `tx` breaks with the next
  `pg`.
- After changing what an integration declares, run `pnpm readmes`. It rewrites its
  README below the mark.
- What a marketer would notice, a fix too, gets an entry at the top of
  `apps/console/src/lib/whats-new.ts` in the same commit (D77). Say what they can see or do now and what was
  wrong before, in their words. What only someone who runs Olanva would notice is told by its commit. Leave the
  old entries as they are, as their number says what each person has read.
- New work the worker does for each client, that waits on a vendor or can run long, goes through `perClient`
  in `apps/worker/src/loop.ts`, so one client holds up no other (B400).
- Each thing is said once (D72): an ad platform in `packages/platforms`, a built-in tool in
  `packages/catalogue/package.json`, an API answer in `packages/api-types`. `docs/development.md`
  says where anything new goes.
- Apps never import each other, and shared console code never imports a page. Lint refuses it.
- `pnpm format` lays the code out (Oxfmt) and `pnpm lint` finds mistakes (Oxlint). Don't
  format by hand. A rule turned off for one line says why.
- Run `pnpm test` in a package, not bare `vitest`, so types are checked too.

## Commits

`type(scope): short command`. A verb first, 3 to 6 words, lowercase.

- `feat(performance): add refunds`
- `fix(links): keep pasted url`
- `docs(brand): add brand guide`

Name the change and stop. No commas, no body, no behaviour numbers, no
attribution lines. Types are `feat`, `fix`, `docs`, `test`, `refactor`, `chore`
and `build`. `feat` and `fix` become the release notes, so word them for someone
who runs Olanva, and use another type for what they wouldn't notice. An `!`
before the colon, as in `feat(api)!: rename events`, says it breaks what people
have. The scope is the package, page or tool. One change per commit, on `main`.

## Done means

`pnpm check` and `pnpm turbo run typecheck build` pass, the package's tests pass, and for
anything seen, the browser tests in `e2e` pass and you looked at it. `test:all` tries
the console in every browser too, for a release.
