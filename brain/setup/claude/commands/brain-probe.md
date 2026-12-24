---
description: Use when asked to hunt for faults across a whole release or product with several agents. Small models read every part and file suspicions, a strong model proves or refutes each one
argument-hint: <older version to compare with, or folders; empty for the whole product>
---
This starts many agents (two or three for each part, then judges). Say how many before you start them, unless the user already asked for a hunt of this size. For a normal diff use `review --base <ref>` and one agent instead.

1. If "$ARGUMENTS" names an older version (a tag, a branch, a commit), run `node brain/neurolane.mjs probe start --base <ref>`: it hunts for what the change broke. Otherwise run `node brain/neurolane.mjs probe start [folder ...]`: it hunts for what the product should obviously do and doesn't.
2. Start the scouts it asks for, side by side, on the models it names, each with only the sentence it gives. You read none of the code meanwhile.
3. Run `probe report`. Start the scouts it names again until it says every part was read. A scout that says it skipped a page did not read it, whatever the report says: give that part to a fresh reader.
4. Start judges on your strongest model, as many as `probe judge` advises, each with its own share: "Run `node brain/neurolane.mjs probe judge --share 1/3` and do what it says until every suspicion has a verdict. Don't change the product's code." A judge must not have scouted. If the repo can run, tell them how to run a small test.
5. Run `probe report` and check the most serious findings yourself in the code: a verdict is a claim, not proof. Report them to the user with file and line, what breaks for whom, and the evidence. Say what was not read or stayed open. No finding is not an all-clear.

If you can't start agents, do the parts yourself one after another, and judge in a fresh session.

What to expect: in our tests on four open-source projects with 16 hidden bugs each, this found about as many as one strong agent reading alone: 30 against 29 of 32 in releases, 22 against 23 of 32 in products without an older version. Several strong agents that split the code found more in products (27 of 32). Its use is a record of what was read, suspected and refuted, not a higher score.
