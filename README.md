# neurolane

neurolane gives AI coding agents a neural knowledge graph of your product. The graph runs from the vision through epics, stories and tasks down to the frontend, backend and integration code. The agent works from compact summaries and opens a node only when it needs the detail, so its context stays small.

- **Neurons, not documents.** Each node carries a short summary for AI readers, a digest and a full body, and expands into branches and facets such as git, CI/CD and code.
- **Self-igniting.** Every prompt and file edit fires the neurons whose receptors match. The charge spreads along weighted synapses, and the agent is told which neurons lit up, why, and what exists there today.
- **Change lanes.** Every change goes through the brain before it touches the code. The agent checks the ask, opens a lane for the branch, and adds temporary nodes and links. A production deploy makes them permanent. A revert or rollback removes them. A node marked for removal leaves the graph only when the branch merges to main.
- **Nothing to deploy.** Everything is plain files in git, run by a zero-dependency Node script (Node 18 or later).
- **Any agent, any model.** The CLI works in every agent that can run a shell command. `install` wires the protocol and the `brain-*` skills into Claude Code, OpenAI Codex, Gemini CLI, GitHub Copilot, Cursor and any agent that reads `AGENTS.md`, including open-source agents running open models.

## Install a release

Pick a version from [Releases](https://github.com/ankur-dm/neurolane/releases) and pin it. From the root of the repo you want to map:

```sh
V=v0.1.0
curl -fsSL https://github.com/ankur-dm/neurolane/releases/download/$V/neurolane-$V.tar.gz \
  | tar -xz --strip-components=1 neurolane-$V/brain
node brain/neurolane.mjs init --vision "One or two sentences about the product"
node brain/neurolane.mjs install --target all    # or pick targets, see below
cp brain/git-hooks/post-merge .git/hooks/
```

On Windows, download `neurolane-$V.zip` instead and copy its `brain/` folder into your repo. Each release also has a `SHA256SUMS` file to check the download against.

### Agent platforms

`install --target` takes a comma-separated list. The default is `claude,agents`.

| Target | For | Protocol goes into | Skills go into | Hooks |
| --- | --- | --- | --- | --- |
| `claude` | Claude Code | `CLAUDE.md` | `.claude/commands/` (as `/brain-*`) | yes: ignition on every prompt and edit, and the pre-edit lane gate |
| `agents` | OpenAI Codex, Cursor, OpenCode, Amp, Jules, Kiro, Goose, Aider and other `AGENTS.md` agents | `AGENTS.md` | `.agents/skills/` | none: the protocol tells the agent to run `ignite` and `gate` |
| `gemini` | Gemini CLI | `GEMINI.md` | `.gemini/skills/` | none |
| `copilot` | GitHub Copilot | `AGENTS.md` | `.github/skills/` | none |
| `all` | every target above | | | |

The protocol is written as a block between `<!-- neurolane:begin -->` and `<!-- neurolane:end -->` markers, so `install` never touches the rest of your file and can update the block later. Skills use the [Agent Skills](https://agentskills.io) `SKILL.md` format. For an agent that reads none of these files, put `brain/setup/protocol.md` in its system prompt.

### Upgrade

Upgrades replace only the CLI, engine, skills and hooks. Your neurons, lanes, synapses and `schema.yaml` stay as they are.

```sh
V=v0.2.0
rm -rf brain/engine brain/setup brain/git-hooks
curl -fsSL https://github.com/ankur-dm/neurolane/releases/download/$V/neurolane-$V.tar.gz \
  | tar -xz --strip-components=1 neurolane-$V/brain
node brain/neurolane.mjs install --target all   # refresh the protocol, skills and hooks
node brain/neurolane.mjs version
```

Read [`CHANGELOG.md`](CHANGELOG.md) before a minor upgrade while neurolane is on 0.x: breaking changes and their migration steps are listed there.

## Using it

Restart your agent, then ask it to run the `brain-map` skill (`/brain-map` in Claude Code) to grow the graph. `node brain/neurolane.mjs help` lists every command, and `node brain/neurolane.mjs view` writes a browsable map you can open in a browser.

To describe how this service connects to others (its clients, the services it calls, rate limits, config, security and deploy), run the `brain-eco` skill. It keeps that map in `brain/ecosystem/`, out of everyday context, and `node brain/neurolane.mjs eco join --with ../other-service` combines two services' maps so an agent sees one system. Across many services, each one publishes its card to a shared registry folder (`eco publish`), hears only about changes that reach its own plugs (`eco changes`), and can see how far a change would travel (`eco cascade`). This is an alpha: see [the spec](brain/setup/ecosystem/SPEC.md).

In your deploy pipeline, after a successful production deploy, run:

```sh
node brain/neurolane.mjs lane promote --merged
```

Then commit the `brain/` changes.

## Docs

- [`brain/setup/protocol.md`](brain/setup/protocol.md): the protocol every agent session follows. `install` copies it into `CLAUDE.md`, `AGENTS.md` or `GEMINI.md`.
- [`brain/setup/ecosystem/SPEC.md`](brain/setup/ecosystem/SPEC.md): the open `neurolane-eco/v1` format for sockets, plugs and ops (alpha).
- [`CHANGELOG.md`](CHANGELOG.md): what changed in each release.
- [`RELEASING.md`](RELEASING.md): what a version number promises, and how to cut a release.
- [`brain/README.md`](brain/README.md): file layout, neuron fields, how ignition and lanes work.
- Tests: `npm test` (Node 18 or later, no install step).

## License

[MIT](LICENSE)
