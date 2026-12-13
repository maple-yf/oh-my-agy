---
name: oma
description: Zero-token local summary of active context window, session tokens, 5h/7d quota exhaustion ETA, and direct link to Oh-My-Agy AUX_PANE.
---

# /oma

Shows a local zero-token telemetry summary via `PreInvocation` hook (`terminationBehavior: "terminate"`).

If the invocation passes through to the model:
- Briefly summarize that live metrics are available in the **Oh-My-Agy** side panel (`[Oh-My-Agy](sidecar://oh-my-agy/oh-my-agy/)`), without making extra tool calls.
