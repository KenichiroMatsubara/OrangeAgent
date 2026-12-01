---
status: accepted
---

# Extract memories from what people said, and judge them before keeping them


The Account's D1 stays the record and Vectorize becomes an index rebuilt from it, rather than moving the Memory into a Durable Object per Account as the cf-memory design this follows proposed: each Account already has its own D1, with Time Travel for point-in-time recovery, and a second store of record would sit outside the migration rehearsal every pull request runs (ADR 0174). For the same reason keyword search is an ordinary table of character bigrams rather than an FTS5 virtual table: D1 does not export a database that holds a virtual table, so one FTS5 table in one Account would stop the rehearsal for every pull request.


## Considered Options

- **Stricter rules on what the AI passes in.** Duplicate and length checks on `addToMCPMemory` still keep the AI's summary, not what was said, so a hallucinated detail has nothing to be checked against.
- **A Durable Object per Account holding the Memory in its own SQLite, with FTS5.** It gives transactions and alarms, but D1 already gives both through `batch()` and the Account Job tick, and it would put a store of record outside the rehearsal and the production export.
- **The Account's own AI Connection for extraction and judgement.** Thresholds are calibrated against one model; letting each Account's chosen model judge would make them meaningless. Workers AI already embeds every memory.

## Consequences

- `addToMCPMemory` and `searchMCPMemory` are removed; Tool Grants naming `searchMCPMemory` are rewritten to `memory.search`, and an Automation Revision that names it is read as `memory.search`.
- Operator Chat no longer has a tool to keep a memory; whether its exchanges become Episodes is one Account setting on 記憶.
- Erasing a memory for good also blanks its evidence in the Episode, or re-extraction would bring it back.
