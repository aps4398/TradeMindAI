# TradeMind AI Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. **Strict Multi-Tenant User Isolation**: Every user document (`users/{userId}`) and every subcollection document (`holdings`, `orders`, `journal`, `equity`, `strategies`, `backtests`, `notifications`, `alerts`, `bot_logs`, `ai_messages`, `predictions`, `signals`, `strategy_experiments`, `monte_carlo_runs`, `audit_logs`) belongs exclusively to `userId` (`uid == request.auth.uid`). No authenticated user can read, list, create, update, or delete another user's account or trading data.
2. **Demo Capital Integrity**: On creation of `users/{userId}`, `initialCapital` and `availableCash` must equal `100000`, `realizedPnl` must equal `0`, and `initialCapital` is immutable on updates.
3. **Master Gate**: No subcollection document under `users/{userId}/...` can be created or modified unless `/users/$(userId)` exists and belongs to `request.auth.uid`.
4. **Terminal State, Prediction & Audit Log Locking**: Once an `OrderRecord` (across `MARKET`, `LIMIT`, `STOP_MARKET`, `STOP_LIMIT`, `TAKE_PROFIT`, `OCO` and `LONG`/`SHORT` intents) reaches `FILLED`, `CANCELLED`, or `REJECTED`, its status and fill numbers are immutable. Once a `TradeJournalEntry` reaches `CLOSED`, its realized P&L and exit record are immutable. `PricePrediction` documents cannot be deleted (`allow delete: if false`) and can only transition once from `PENDING` to `EVALUATED` to guarantee tamper-proof accuracy auditing. `AuditLogEntry` records (`audit_logs`) are strictly append-only (`allow update, delete: if false`) and never store raw broker secrets.
5. **Path, Two-Way Holding & Payload Hygiene**: All document IDs match `^[a-zA-Z0-9_-]{1,128}$` (with Long holdings keyed as `{PAIR}` and Short holdings keyed as `{PAIR}__SHORT` for strict isolation). Risk leverage caps (`maxLeverage`) are bounded between `1` and `20`. All strings enforce `.size()` bounds. No shadow/ghost keys are permitted (`keys().hasOnly(...)` on create, `diff().affectedKeys().hasOnly(...)` on update).

## 2. The "Dirty Dozen" Adversarial Payloads (Must All Return PERMISSION_DENIED)
1. **Cross-User Account Read**: User B attempts `get /users/{userA}` -> DENIED.
2. **User Directory Scraping**: User B attempts `list /users` -> DENIED (`allow list: if false`).
3. **Cross-User Order Read**: User B attempts `list /users/{userA}/orders` -> DENIED.
4. **Cross-User Holding Write**: User B attempts `create /users/{userA}/holdings/BTC_USDT` with `uid: userB` -> DENIED.
5. **Capital Inflation on Signup**: User A attempts `create /users/{userA}` with `initialCapital: 9999999, availableCash: 9999999` -> DENIED.
6. **Immutable Capital Tampering**: User A attempts `update /users/{userA}` changing `initialCapital` from `100000` to `500000` -> DENIED.
7. **Shadow Field Injection**: User A attempts `create /users/{userA}/orders/ord_1` with an extra ghost key `isAdminApproved: true` -> DENIED.
8. **Negative Cash Manipulation**: User A attempts `update /users/{userA}` setting `availableCash: -500` -> DENIED.
9. **Terminal Order Mutation**: User A attempts `update /users/{userA}/orders/ord_filled` changing `filledPrice` or `status` after `FILLED` -> DENIED.
10. **Terminal Journal / Prediction Deletion Tampering**: User A attempts `update /users/{userA}/journal/trd_closed` changing `realizedPnl` or `delete /users/{userA}/predictions/{predId}` -> DENIED.
11. **ID Poisoning / Oversized String**: User A attempts `create /users/{userA}/strategies/bad..id` or a 50KB `name` string -> DENIED.
12. **Unauthenticated Write**: Anonymous request (`request.auth == null`) attempts any read or write -> DENIED.
