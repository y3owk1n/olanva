# Contributing

Olanva is in alpha, and its shape still changes. Open an issue before a large
change. Report a security problem [in private](SECURITY.md) instead.
Be kind. The [code of conduct](CODE_OF_CONDUCT.md) applies everywhere here.

## 1. Get it running

You need three things:

- **Node 26** or later. With nvm, `nvm install` in this folder picks it. A bare Ubuntu or Debian needs
  `sudo apt install libatomic1` first.
- **pnpm**: `npm install -g pnpm`. It switches to the version this project uses by itself.
- **Docker**, running. It holds the database.

Or only Docker, with an editor that opens [dev containers](https://containers.dev/supporting), such as VS Code.
Open the clone in it, choose **Reopen in Container**, and run `pnpm dev` when that is done.

On Windows, use [WSL](https://learn.microsoft.com/windows/wsl/install).

```sh
git clone https://github.com/y3owk1n/olanva.git
cd olanva
pnpm install
pnpm dev
```

`pnpm dev` first says what your machine lacks, if anything. The first run downloads the database and
builds, so it takes a few minutes. When it says **Olanva is ready**, it shows your login.

|                       |                                      |
| --------------------- | ------------------------------------ |
| http://localhost:5173 | The console                          |
| http://localhost:8070 | A demo shop, already connected to it |

Click around the demo shop, then watch it arrive in the console. Everything restarts by itself when
you save, and a mistake in the types shows in the terminal.

**Want something to look at?** It starts empty. `pnpm demos` fills three made-up businesses with two
months of customers, ads and sales. Stop `pnpm dev` first. It is only worth the wait if your change is
about reports.

Use [oku](https://github.com/y3owk1n/oku)? `oku sync` and `oku allow` give you the exact tools.

## 2. Make a change

[Some are waiting for someone](https://github.com/y3owk1n/olanva/issues?q=is%3Aopen+label%3A%22good+first+issue%22%2C%22help+wanted%22).
Others that are good to start with:

- **Say something better.** A word in the console or the docs that made you stop.
- **Add a tool.** `pnpm new-tool acme "Acme"` makes its folder, and [plugins](docs/plugins.md) says
  how to fill it in. It needs to know nothing of the rest.
- **Add a way to connect a site.** A file for a server or host that isn't in
  [`packages/recipes/files`](packages/recipes/files) yet.
- **Try a tool you have an account with.** Most were built from the vendor's docs alone. Whether one
  works for real is worth as much as code.

To find your way, start with [where things go](docs/development.md#where-things-are). The rules that
aren't obvious are in [AGENTS.md](AGENTS.md), for people and coding agents alike.

## 3. Check it

```sh
pnpm check        # layout and mistakes. pnpm format fixes the layout
pnpm test:quick   # the packages you changed, and those that use them
```

Changed something people see? Look at it, on a phone's width too. Then run the browser tests about it:

```sh
pnpm --filter @olanva/e2e exec playwright install chromium   # once, with --with-deps on Linux
pnpm build                                                   # they try what was built
pnpm --filter @olanva/e2e exec playwright test --project=chromium -g "a word from its name"
```

Each promise in `prd/behaviours.md` has a number, and its test starts with it. If yours changes what
Olanva does, change that line and its test together. Nothing else needs a test.

Would a marketer notice it? Tell them, with a line at the top of `apps/console/src/lib/whats-new.ts`.

## 4. Send it

Open a pull request against `main` that says what changed and why. One change each, with a title
written as `type(scope): short command`, such as `fix(links): keep pasted url`. Yours along the way can
say anything, as they are usually joined into one commit with that title.
`feat` and `fix` are what the next release's notes are made of, so keep them for what someone who runs
Olanva would notice. The rest is `docs`, `test`, `refactor`, `chore` or `build`.
The same checks run on your pull request by themselves, with the browser tests and an install.

By sending it you agree to share it under the [Apache 2.0 licence](LICENSE).

## When it doesn't work

|                                  |                                                                             |
| -------------------------------- | --------------------------------------------------------------------------- |
| "This machine is not ready yet"  | It lists what to put right                                                  |
| You lost the login               | It is in `.dev-login`, unless you changed it                                |
| Something is odd after an update | Stop it, then `pnpm install` and `pnpm dev`                                 |
| You want to start over           | `docker compose down -v`, then `pnpm dev`. It deletes all local Olanva data |

Still stuck? [Ask](https://github.com/y3owk1n/olanva/issues/new?template=question.yml), with what you ran and what it said.
