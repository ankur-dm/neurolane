---
description: Use when asked to work out or review the team's rules, when a repo has none recorded, or when someone hands over docs, tickets, specs, schemas or logs. It derives the rules from the code and that material, with common sense, and keeps each one with its evidence
argument-hint: [a path, a feature, or files to learn from]
---
Work out the rules "$ARGUMENTS" must keep, so people don't have to write them down.

1. `node brain/neurolane.mjs learn <path or words>` prints a worksheet: code no rule is about yet, who calls it, its tests, its history and what the repo's texts say about it. With no argument it picks the code that matters most. Material the person gave you goes in with `--from file,file`. For a picture, a PDF or a page you can only read yourself, write what it says to a text file first.
2. Read it as someone who knows the product, not as a compiler. Ask what a person would take for granted here and what a later change could quietly break. Open other code only to settle a doubt.
3. Record the rules in one call: `learn --add` with one JSON object per line on stdin, as the worksheet shows. One promise per rule, in the product's words. Name the code that must keep it (`at`) and what shows it (`from`). `sense` is honest when nothing but common sense does. If the code breaks a rule you are sure of, don't bend the rule: tell the person.
4. Run `learn` again for the next area until it adds little. Three good rules an area beat ten.
5. Show the person the list (`learn --list`), the doubtful ones first. Rules stay "assumed" until they say so: `learn --ok <id>`, or `learn --drop <id> --note "<why>"` for a wrong one, which is then never learned again. Never confirm one yourself.

To do this without a session, such as in a nightly job: `learn --run "<agent command that reads stdin>" --rounds 5`.
