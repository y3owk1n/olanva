# Accounts and sign-in

## Who can sign in

An admin makes every account, under **Accounts**. Nobody can sign up. Each new
person gets a password shown once, which they change from the account menu.
Then a workspace's owner adds them under Settings, with a role:

| Role     | What they can do                                            |
| -------- | ----------------------------------------------------------- |
| Owner    | Everything, including people and sources                    |
| Marketer | Edits and publishes                                         |
| Privacy  | Reads, and erases people                                    |
| Viewer   | Reads everything, people's details too                      |
| Reports  | Performance, Journeys and Ad costs, and never who anyone is |

Give a contractor a last day, and their access ends by itself after it.

From Accounts an admin can also make someone an admin, sign them out
everywhere, reset how they sign in, or turn them off. Turning someone off signs
them out at once and stops their API keys. Resetting someone deletes their keys.

If the only admin is locked out, make another on the server, then reset the
first:

```sh
docker compose run --rm setup cli admin create --email someone@shop.example
```

## Many workspaces

Put them in groups, such as a brand, a region or a client: **New group**, on the
page of all workspaces. Add someone to the group once, and they have that role in
every workspace in it, and in ones added later.

- A role given inside a workspace wins there. So a group's marketer can be a
  viewer in one of them.
- A group's owner is an owner in all of it, whatever a workspace says, and adds and
  removes the group's people.
- Only an admin makes a group or changes what is in it.

Under **Accounts, Rules**, or on a group, an admin can ask two things of the
workspaces:

- **A second person approves before publishing**, for ad platforms, conversion
  events and consent, or for every change.
- **Every tool waits for the visitor's yes.** A warehouse of your own is left out.

A workspace can be stricter and never less. A rule stops the next publish that
breaks it. What is live stays live, and you are told where that is.

**Results** shows everyone the workspaces they are in side by side, and added up in
one currency, by group if they like.

**Accounts, Who can open what** downloads every person and each workspace they can
open, for the yearly look at who still should.

## Show someone who has no account

**Client link** on Performance makes a link that shows it to whoever has it. It is
live, says nothing about who your customers are, and hides ad spend unless you
tick it. Give it a last day if the work ends. Turn it off in the same place, which
also says when it was last opened.

Treat the link like a password. Anyone it is forwarded to can open it.

To show it inside your own site, such as a client portal, name that site when you make
the link. You get a piece of code to paste there. No other site can show it.

## Connect an AI assistant

**Settings, AI assistant** makes a key and shows what to paste. The assistant can
then read Performance, its splits, returning buyers, Journeys and your notes, for
that one workspace. It can't change anything or see who a customer is, even when an
owner made the key. Revoke it under **API keys**.

It speaks the Model Context Protocol at `/mcp` on the console's address, with the
key as `Authorization: Bearer fwk_...`. The assistant must be able to reach that
address, so one that runs in a vendor's cloud can't use an Olanva on a private network.
What it reads goes to whoever runs the assistant.

## A second step

Anyone can turn on **Two-step sign-in** in the account menu. Signing in then
takes the password and a code from an app such as Google Authenticator or
1Password. Backup codes, shown once, stand in for a lost phone.

An admin who has it on can ask it of everyone, under Accounts. A person without
it adds it the next time they open the console, and sees nothing until then. API
keys don't ask for one, so make few and delete the old ones under Settings.

## Your company's sign-in

People can sign in with Okta, Microsoft Entra, Google Workspace or anything
else that speaks OpenID Connect. Make a web application there with this
redirect address:

```
https://olanva.shop.example/api/auth/callback/sso
```

Then set these in `.env` and run `docker compose up -d`:

```sh
OLANVA_SSO_ISSUER=https://login.acme.example
OLANVA_SSO_CLIENT_ID=...
OLANVA_SSO_CLIENT_SECRET=...
OLANVA_SSO_NAME=Acme
```

The sign-in page now has **Sign in with Acme**. It opens the account an admin
made for the same email. Someone with no account is turned away, unless
`OLANVA_SSO_SIGN_UP=true` makes them one, still with no workspace until an owner
adds them. Only do that with a provider that lets in your own people alone.

With Microsoft, use the address with your tenant's id in it, such as
`https://login.microsoftonline.com/<tenant id>/v2.0`. The one for every company is
refused.

Once everyone can get in that way, `OLANVA_SSO_ONLY=true` turns passwords off.
Someone who signs in through your company isn't asked for a second step
here, so ask for it there.

### Let the directory say who is in what

A group of workspaces can take its people from your directory. Open the group and
add the directory group's name, or its id with Microsoft, and the role it gives.

Your provider has to put the groups in the token it sends:

| Provider        | What to do there                                                                              |
| --------------- | --------------------------------------------------------------------------------------------- |
| Okta            | Add a `groups` claim to the ID token. Some setups also need `OLANVA_SSO_SCOPES=groups`.       |
| Microsoft Entra | Add the groups claim, for groups assigned to the application. It sends ids, not names.        |
| Others          | Any claim holding a list of names. Set `OLANVA_SSO_GROUPS_CLAIM` if it isn't called `groups`. |

It is read when someone signs in and holds as long as they stay signed in, a week
at most. Set `OLANVA_SESSION_HOURS` shorter for people moved or let go to lose
access sooner, or turn them off under Accounts to do it at once.

SAML and SCIM aren't there yet.

## What is kept

**Accounts, Security log** has every sign-in, failed try and change to an
account or a tool, with who, when and from where. Each workspace's own changes
are under its History. Both download as a spreadsheet, for your own archive.

To have both in the tool your company watches, choose **Set it up** on the
security log. Entries are posted there within half a minute, as a JSON array:

```json
[{ "id": "workspace-812", "at": "2026-12-23T01:15:06.375Z", "who": "ana@shop.example",
   "action": "publish", "about": "version 14", "address": null, "workspace": "Shop EU",
   "detail": { "items": ["destinations.meta"] } }]
```

| Tool    | Address                                              | Header and key                    |
| ------- | ---------------------------------------------------- | --------------------------------- |
| Splunk  | `https://<host>:8088/services/collector/raw`         | `Authorization`, `Splunk <token>` |
| Datadog | `https://http-intake.logs.datadoghq.com/api/v2/logs` | `DD-API-KEY`, the key             |
| Others  | Any address that takes JSON by POST                  | Whatever it asks for              |

If it can't be reached, nothing is lost. The page says so, and it catches up by
itself. An entry can come twice, so tell them apart by `id`.

A person is signed in for 7 days since they were last here, or 7 days in all
when they came through your company. Set `OLANVA_SESSION_HOURS` for less. After eight wrong passwords the person waits up
to 15 minutes.
