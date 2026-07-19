# somar

Product analytics for your app, set up in one command.

```bash
npx @somar-labs/cli
```

It detects your framework, installs the SDK, writes the init code, puts your
key in the right env file (never in your source), proposes the events worth
tracking based on **your** product, and connects your AI client to the data.

## What it does

```
✓ Next.js (next is in package.json)
✓ installed @somar-labs/sdk (pnpm)

  Events to track — read from 34 files, nothing left your machine
    checkout_clicked      — there is a handleCheckout/onCheckout in your code
    signup_completed      — you have a signup route
    …
    Deliberately 11, not everything: each event costs you money forever.

✓ wrote components/somar-provider.tsx
✓ added NEXT_PUBLIC_SOMAR_KEY to .env.local (never into your source)
✓ added .env.local to .gitignore
✓ connected Claude Code to your Somar data
```

## Commands

| | |
|---|---|
| `npx @somar-labs/cli` | detect, install, instrument |
| `npx @somar-labs/cli audit` | what's wrong with the instrumentation you have |
| `npx @somar-labs/cli mcp add` | connect your AI client to your Somar data |
| `npx @somar-labs/cli mcp remove` | disconnect it |

### Options

```
--api-key=somar_pk_…    use this key instead of asking
--install-dir=path      set up a different directory
--no-install            don't run the package manager
--no-mcp                don't touch AI client configs
```

## `somar audit`

Install is a moment; instrumentation rots. The audit reads the code you have
and reports what's actually wrong, with file and line:

```
✗ src/checkout.ts:42 — capture("$purchase") is refused: the $ prefix is
  reserved for Somar. This event is never sent.
✗ project — identify() is called but reset() never is. Call reset() on logout,
  or the next person to sign in on that device inherits the last one's identity.
! 3 capture calls — Event names mix snake (2) and spaced (1). Names are case-
  and separator-sensitive, so "signed_up" and "Signed Up" are two events.
```

## What it will never do

- **Put your key in source.** It goes in the env file, and the env file goes in
  `.gitignore`.
- **Write the same thing twice.** Re-running is a no-op, not a second `init()`
  that double-counts every event.
- **Upload your code.** Event proposals come from reading route and handler
  names locally. Nothing leaves your machine unless you opt in.
- **Overwrite what you wrote.** An existing init file, env var, or AI client
  config is left exactly as it is, and we say so.

## Frameworks

Next.js · Remix · Nuxt · SvelteKit · Astro · Angular · React Native · Vue ·
Svelte · React · Express · iOS/macOS · Flutter · Django · Rails · Laravel ·
Python

If yours isn't detected, the command tells you rather than guessing.

## Tests

```bash
npm test
```

Builds real fixture projects in a temp directory and runs the real command
against them. Nothing is mocked.
