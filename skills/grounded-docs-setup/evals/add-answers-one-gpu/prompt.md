---
tags: [grounded-docs-setup]
max_turns: 30
timeout_seconds: 900
allowed_tools: [Read, Glob, Grep, Skill, Write, Edit, Bash]
---

My Grounded Docs server works with embeddings already (docker compose, one container). Now I want the "full pipeline": ranked results and written answers. The machine has one RTX 4070 with 12 GB and 32 GB RAM, and I have an Anthropic API key. Should the answer model be local or Claude? Tell me what to add to my .env and what it will cost me, in time and money.
