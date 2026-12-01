---
status: superseded by ADR-0197
---

# Keep a Memory people can read and correct

An Account keeps a Memory that works exactly as mcp-memory (github.com/Puliczek/mcp-memory) does. Its runs reach it through mcp-memory's two tools, unchanged in name, description, parameters, storage, search, and answer: `addToMCPMemory` keeps what the AI chooses to keep, as often as the description asks it to, and `searchMCPMemory` returns the memories nearest in meaning. Only a run a person is at may keep one: Operator Chat and an Operator Token's CLI. An Automation may only search, when its Tool Grant names `searchMCPMemory`, and never keeps one, not even as a Planned Write. An Access Token reaches neither. This revises ADR 0150, which gave an Automation no memory at all.



## Considered Options

- **Let an Automation keep memories too, as Planned Writes.** An Automation runs when nobody is asking, so what it keeps would be exactly the unchecked claim ADR 0150 refused.
- **Give an Access Token the Memory.** An outside agent acts on documents its operator never wrote; reading the Account's preferences would hand it facts the Account kept for its own runs.
