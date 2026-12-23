# Working in this repo: the brain comes first

`brain/` holds a map of this product: neurons that say what each part does, which rules apply to it and where its code is. It exists so you load less: the few notes that fit the job, then the code they name.

Commands run as `node brain/neurolane.mjs <command>` (`help` lists them). Details for anything below are in `brain/setup/guide.md`: open the one section you need, never the whole file up front.

## Finding your way

- **Hooks bring the notes to you** (Claude Code, Codex, Gemini CLI, Copilot CLI): `[brain] Neurons fired` for your request, rules that apply as you edit, and one line next to a search. Read them, then open the files under `code:`. Don't sweep folders or read whole directories to orient yourself.
- **Without hooks:** run `ignite --text "<the ask>"` at the start of every ask, `ignite --files <path>` after an edit, and `gate <path>` before one.
- **When the work moves on** to a part the notes so far don't cover (a later step of a long job, another module), run `ignite --text "<that step>"` before you search. After a context reset, run it for the step you are on.
- **More than 40 team rules** (the first note says so): run `rules --titles` once, pick by meaning what may bind any step of the job, then `read <name> <name> ...` in one call.
- **A question** gets one call: `ask "<question>"` (exact lines, owner, rules). **A review:** `review [--base <ref>]`, then the diff; for a release or another diff too big for one reader, `review --split`. **Code that may already be broken:** `attack`. **Does what we store work as it obviously should:** `tables`. **How it starts:** `boot`. These need no lane and no other brain commands.
- Trust the code where a note and the code differ. If nothing fired, try `search <words>`, then search the code.
- Subagents you start should begin from the brain too.

## Changing code

- **Notes marked `(concept)` are rules.** Follow them, also when the request doesn't mention them.
- **Edit where the code already lives.** Put new code next to code like it, in the files under `code:`. Create a file only when none of them is a natural home, beside its siblings and named like them. No parallel folder, no `new_` or `v2` copy.
- **Every change belongs to a change lane.** With hooks it opens by itself on your first edit. Without hooks run `lane open --ask "<the ask>"` once. A small change needs nothing else: no `search`, `pack`, `impact`, `lane status` or `check`.
- **Keep the notes true.** If what a neuron says is no longer so, `update <id> --summary/--on-fire/--paths ... --note "why"`. For a genuinely new capability, add one neuron at the end: `add <id> --kind ... --parent ... --summary ... --on-fire ... --terms ... --paths ...`. Tie a claim about one function to it with `fact <id> "... @name"`.
- **Only when a change reshapes a contract, or replaces or conflicts with a neuron:** follow "Every change goes through a change lane" in the guide first (`impact <id>`, `lane peers`, `lane remove <id> --reason ...`), and ask the user about a real conflict with another lane before editing.
- **Edges to other services** (`edges:` or `[eco]` lines): run `eco impact <socket>` before you change a contract. See "Across services" in the guide.
- **Tests:** while you work, run only those for what you changed. Run the full suite once before a commit, if you were asked to commit or the project requires it.

## Housekeeping

- Commit `brain/` changes with the code they describe. Never reuse an id or delete neuron files by hand.
- After a merge to main run `lane sync`, after a production deploy `lane promote --merged`, for a dropped branch `lane drop <name>`. `check` validates the graph.
