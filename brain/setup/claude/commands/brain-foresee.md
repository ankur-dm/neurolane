---
description: Use before a cheaper model builds a change that reaches several places. The strongest model looks once and lists what the change can break unmentioned; the builder works from that list
argument-hint: <the change request>
---
Skip this when the strongest model you have will also build the change: it already thinks these through by itself. Skip it for a small fix.

1. **Foresee, once.** Give the request to one agent on the strongest model available (a subagent with its model set; if you are that model, do it yourself). One agent, one pass, no debate. Its instructions:

   > Change request: $ARGUMENTS
   >
   > Don't implement it. Name every place in the existing code where behaviour would become wrong, inconsistent or unsafe if the change ignored it. You have one single tool call for looking (one shell command, which may read several files), so choose it well. Reading this request and saving the answer don't count. Save the answer to `brain/.index/foresee.md`: one line per place, at most 45 lines, most important first, each as `path:function - what goes wrong there`. Only name places you have reason to believe exist. Final reply: only "done".

2. **Build.** Give the building agent the request and the path of that file, with this note:

   > A more experienced colleague took one short look and wrote down the places that may go wrong if this change ignores them. It is a reminder, not a specification: some lines are wrong, some don't matter, and something may be missing. Open the places yourself and decide for each line: handle it, or leave it because it doesn't apply. The request decides what is right.

3. **Forget the list, keep what lasts.** Delete the file when the change is done. If a line turned out to be a lasting rule of this system, record it on the neuron that owns the code (`update <id> --on-fire ...` or `fact <id> "... @symbol"`). Don't store the whole list.
