# Security

## Report a problem

Please don't open a public issue. On this repo's GitHub page, open **Security**,
then **Report a vulnerability**. Only the maintainers can see what you send.

Tell us what an attacker could do, how to reproduce it, and the commit you
tested. Leave out real people's data and working keys.

## What is covered

Olanva is in alpha and has no releases, so fixes go to `main` only. Run the
latest commit.

Known limits, so not a report on their own:

- A plugin's script on a site, which an admin has to switch on, can read
  everything on the page. Nothing can seal it off there.
- A plugin can do what it likes with the data it was allowed, at the places it
  was allowed to send it.
- An instance admin can install plugins, so they can reach everything.

A way for a workspace's member to read another workspace, for a visitor to reach
the console's data, or for a saved key to be read back is
always worth a report. So is a plugin that reaches a host, a file or personal
details it wasn't allowed.

## For maintainers

Private reporting is a GitHub setting that only a public repo has. Turn it on
the moment this one is public, or the button above isn't there:

```sh
gh api -X PUT repos/y3owk1n/olanva/private-vulnerability-reporting
```
