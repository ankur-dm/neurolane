---
description: Use when asked to hunt for faults across a whole release or product with several agents. Strong readers each go through all of it and file suspicions, judges prove or refute each one, and the record is kept for the next hunt
argument-hint: <older version to compare with, or folders; empty for the whole product>
---
This starts several agents on your strongest model (three readers, more for a big codebase, then one or two judges). Say how many before you start them, unless the user already asked for a hunt of this size. For a normal diff use `review --base <ref>` and one agent instead.

1. If "$ARGUMENTS" names an older version (a tag, a branch, a commit), run `node brain/neurolane.mjs probe start --base <ref>`: it hunts for what the change broke. Otherwise run `node brain/neurolane.mjs probe start [folder ...]`: it hunts for what the product should obviously do and doesn't.
2. Start the readers it asks for, side by side, on your strongest model, each with only the sentence it gives and a temporary folder of its own outside the repo for helper files. Each reads everything, with another question. You read none of the code meanwhile.
3. Run `probe report`. Start the passes it names again until it says every part was read. A reader that says it skipped a page did not read it, whatever the report says: give that pass to a fresh reader.
4. Start judges on your strongest model, as many as `probe judge` advises, each with its own share: "Run `node brain/neurolane.mjs probe judge --share 1/3` and do what it says until every suspicion has a verdict. Don't change the product's code." A judge must not have been a reader. If the repo can run, tell them how to run a small test.
5. Run `probe report` and check the most serious findings yourself in the code: a verdict is a claim, not proof. Report them to the user with file and line, what breaks for whom, and the evidence. Say what was not read or stayed open. No finding is not an all-clear.
6. Commit `brain/checks/`: who read which function and what was refuted and why. The next `probe start` begins with what changed since, shows the old answers beside the code, and drops an answer when its function or something it uses changed. Confirmed faults are not in that file, because an unfixed weakness does not belong in git: they stay in `brain/.index/probe-real.jsonl` on this machine.

If you can't start agents, do the parts yourself one after another, and judge in a fresh session.

What to expect: on two open-source projects with 16 hidden bugs each, read once and again after an update, this found 32 of 32. Three plain strong agents that each read everything, with a checker after them and a list of what they had confirmed before, found 31 of 32 for about the same effort. So several strong full readings find the bugs, not this tool: its use is the order, the pages and the kept record. An earlier version with small models as readers found no more than one strong agent.
