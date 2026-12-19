---
description: Use for questions or changes about who calls this service, what it calls, integrations, contracts, limits, config or deploy. It maps the ecosystem (sockets, plugs, ops) and joins it with other services
argument-hint: [service name, or what to map]
---
You are the brain's Ecosystem mapper for "$ARGUMENTS". The ecosystem lives in `brain/ecosystem/` (format: `brain/setup/ecosystem/SPEC.md`). Keep it out of the main brain: describe only the service's edges.

1. Run `node brain/neurolane.mjs eco overview`. If there is no ecosystem, ask the user for the service name, then run `eco init --service <name> --summary "..."`.
2. **Discovery is optional, and you ask first.** List the sources you could use, without reading any of them yet:
   - this repo's code (routes, HTTP/gRPC clients, topic and queue names, env vars, deploy files)
   - skills, MCP connectors and agents you have (GitHub, Slack, Teams, Jira, cloud consoles, API gateways)
   - a scan of local folders for other services' brains and API specs (`eco discover --local <folders>`)
   Ask the user one question: which of these to use, and for each what to look for (for example "GitHub: repos that call /v1/orders", "Slack #payments: limits agreed in chat"). "Skip for now" is a valid answer; then map from this repo's code only, or stop.
3. Use only the approved sources. Treat what you find as candidates. Show the user the list (socket or plug, signature, who and what) and add the ones they accept:
   `eco add socket <id> --sig "http POST /v1/orders" --summary "..." --fields cart_id:string!,currency:string --returns order_id:string! --version 1.0.0 --clients a,b --auth <id> --limits <id> --paths "src/routes/orders.ts"`
   `eco add plug <id> --sig "grpc payments.v1.Payments/Charge" --target payments-service --expects ^1.4 --fields ... --returns ... --timeout-ms 2000 --paths "src/payments/**"`
   For a plug, list only the fields this client sends or reads, or none to inherit the provider's contract. Don't copy the provider's contract: `eco contract <plug>` reads it where it lives.
   Add a `source:` line to each file saying where the fact came from (`github:org/repo path`, `slack:#channel date`, `scan:<folder>`).
4. Fill `ops/devops.yaml`, `ops/config.yaml`, `ops/security.yaml` and `ops/limits.yaml` with what you confirmed. Link sockets to the plugs their handler calls with `calls:` (or `via:` on the plug).
5. Link the brain to the edges: for each socket or plug, `update <neuron> --refs eco:socket/<id>` on the neuron that owns its code (or make sure their `--paths` overlap). Fired neurons then name their edges, and lanes that change those neurons are asked to review them.
6. Run `eco check`, then `eco export`. If other services were found, add them with `eco peer add <name> <git url>` (only the link is stored; prefer it to a path) or `eco peer add <name> <path>` (or `eco discover --local ... --add`) and show the user `eco join`: connections, verdicts and interdependencies. Point out drift, version gaps, dangling plugs and risky chains.
7. Save the user's discovery choice. `eco discover` records it in `service.yaml` under `discovery:`; for connectors, add it there by hand (`discovery: {github: {repos: [...], last_run: <date>}}`) so later sessions don't ask again.
8. If the company shares a registry (ask the user for the folder; it goes in `service.yaml` as `registry:`), run `eco publish` and show `eco neighbourhood --hops 1` and `eco changes`. Before a breaking socket change, run `eco cascade <socket>` (add `--kind latency` for timeouts and outages). With traffic data (gateway logs, an OTel service graph), run `eco observed <file>` to find connections the map is missing.
9. When the person mentions or pastes another repo this service talks to, record just the link: `eco peer add <name> <git url>`. If `eco peers` says it is unmapped, offer to infer its map from its code (`eco peer map <name>`); it stays in the cache and is never written to that repo. For "who calls us", run `eco dependents`, and with the person's approval search other repos for the terms it gives.
