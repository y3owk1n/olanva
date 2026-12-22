# Accounts and sign-in

## Who can sign in

An admin makes every account, under **Accounts**. Nobody can sign up. Each new
person gets a password shown once, which they change from the account menu.
Then a workspace's owner adds them under Settings, with a role:

| Role | What they can do |
| --- | --- |
| Owner | Everything, including people and sources |
| Marketer | Edits and publishes |
| Privacy | Reads, and erases people |
| Viewer | Reads everything, people's details too |
| Reports | Performance, Journeys and Ad costs, and never who anyone is |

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

**Accounts, Who can open what** downloads every person and each workspace they can
open, for the yearly look at who still should.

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

SAML isn't there yet, nor is turning people off here when they leave the
company there. Do that under Accounts.

## What is kept

**Accounts, Security log** has every sign-in, failed try and change to an
account or a tool, with who, when and from where. Each workspace's own changes
are under its History. Both download as a spreadsheet, for your own archive.

A person is signed in for 7 days since they were last here. Set
`OLANVA_SESSION_HOURS` for less. After eight wrong passwords the person waits up
to 15 minutes.
