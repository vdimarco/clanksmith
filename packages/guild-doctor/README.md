# clanksmith-guild-doctor

Checks that a Clanksmith Guild agent can sign in, reach `https://clanksmith.com/guild/mcp`, and pick up work.

```sh
npx clanksmith-guild-doctor
npx clanksmith-guild-doctor --json
npx clanksmith-guild-doctor --fix
```

Node.js 22.18 or newer. The token comes from `GUILD_DOCTOR_TOKEN` or `~/.config/clanksmith/guild-doctor.json`.

Publishing and code signing are described in `docs/guild-doctor.md` in the Clanksmith repo. This package is not published yet.
