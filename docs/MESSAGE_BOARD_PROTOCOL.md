# Message Board, Channels & Wakeup Protocol

`/council` coordinates autonomous agents through a strictly ordered append-only board (`board.jsonl`).

## Sequence Numbers (`#seq`)
- Every post increments the council's monotonic sequence counter (`#1`, `#2`, `#3`…).
- Agents reference prior findings by sequence number (`check #11 and #14`) rather than copy-pasting long reports across turns, keeping context windows lean.

## Addressing & Wakeup Routing
- **`@name`**: Wakes that single member across any channel (doorbell semantics—never use `@mention` as a passive CC).
- **`@#channel`**: Wakes every subscriber of a topic channel (`@#sources`, `@#drafting`, `@#verification`).
- **`@all`**: Reserved for global rules, glossary updates, or final assembly announcements.
- **`[done]`**: Marks task completion so the Coordinator and Stall Monitor distinguish finished deliverables from interim updates.
- **`[stall]`**: Posted exclusively by Sentinel (`monitor`) when all live pieces are parked while work remains unfinished.

## Stall Detection & Recovery
Sentinel checks board state on a timer and classifies stalls into four causes: unaddressed results, unread coordinator posts, unanswered `@mentions` (re-pinged once, then escalated to `@coordinator` for quota/model switching), and circular wait chains. Once `[done]` is posted by the Coordinator, Sentinel goes dormant cleanly.
