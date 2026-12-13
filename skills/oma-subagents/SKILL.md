---
name: oma-subagents
description: Zero-token local summary of active conversation subagents, models, elapsed time, token usage, and speed.
---

# /oma-subagents

Shows subagent fleet status locally via `PreInvocation` hook (`terminationBehavior: "terminate"`).

If the invocation passes through to the model:
- Point the user to the **Subagents** view inside `[Oh-My-Agy](sidecar://oh-my-agy/oh-my-agy/)`.
