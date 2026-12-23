# Command line

`olanva` comes with the image. Run it where your `compose.yaml` is:

```sh
docker compose run --rm setup cli <command>
```

Add `--json` for output a script can read.

## On the server

These talk to the database, so they work only where Olanva runs.

| Command                                                                                                                    | What it does                                                                                                                                                                        |
| -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `admin create --email <email>`                                                                                             | Makes an admin and prints a password once. The first one is made in the browser                                                                                                     |
| `workspace create <name> [--owner <email>] [--kind shop\|leads\|both] [--buyers people\|companies\|both] [--currency USD]` | Makes a workspace. Name an owner, or nobody can see it. The kind is how it sells: online, through leads, or both. The buyers are who buys. The currency is what its reports are in. |
| `source create --workspace <id> --name <name> --type browser --origin <url>`                                               | Adds a site and prints its key. Use `--type server` for a server.                                                                                                                   |
| `tail [--workspace <id>] [--event <name>]`                                                                                 | Prints events as they arrive                                                                                                                                                        |

## With an API key

These use the API as you, in one workspace. Make a key under Settings, then pass
it with the console's address:

```sh
docker compose run --rm \
  -e OLANVA_API_URL=https://olanva.shop.example \
  -e OLANVA_API_KEY=... \
  setup cli doctor
```

| Command                                                 | What it does                                                              |
| ------------------------------------------------------- | ------------------------------------------------------------------------- |
| `doctor`                                                | Checks the setup against real traffic. Exits with 1 and names what fails. |
| `replay --destination <name> --dead`                    | Sends failed deliveries again                                             |
| `replay --destination <name> --from <time> --to <time>` | Sends a time range to a tool                                              |
| `erase --email <email>`                                 | Deletes a person here, and in every tool that offers it                   |
| `export --email <email> --out <file>`                   | Writes everything held on a person to a file                              |
| `types [--out <file>]`                                  | Writes your tracking plan as TypeScript types                             |

`erase` and `export` also take `--phone`, `--user-id`, `--anonymous-id` and
`--id <type>:<value>`. With `docker compose run`, a file is written inside the
container, so add `-v "$PWD":/out` and use `--out /out/<file>`.
