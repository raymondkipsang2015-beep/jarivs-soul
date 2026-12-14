# Jarvis-Soul Firestore Security Specification

## 1. Data Invariants
1. Every document in `/users/{userId}` must have `uid == request.auth.uid == userId`, verified email (`request.auth.token.email_verified == true`), and server timestamps (`createdAt == request.time`, `updatedAt == request.time`).
2. Subcollections (`soul`, `memories`, `skills`, `tasks`, `messages`, `desktopTasks`) cannot exist without a valid parent `/users/{userId}` document (`exists(...)` Master Gate).
3. Every subcollection document must bind `ownerId == request.auth.uid == userId`, which is immutable after creation.
4. All document IDs (`userId`, `configId`, `memoryId`, `skillId`, `taskId`, `messageId`, `desktopTaskId`) must match `^[a-zA-Z0-9_\-]+$` and stay `<= 128` characters.
5. `TaskItem` enforces terminal state locking once `status == 'completed'`, and `DesktopTask` enforces terminal state locking once `status in ['completed', 'aborted']` (deletion remains allowed).
6. No PII (`email`, `phone`, `address`), raw screenshots, or credentials are stored in Firestore.

## 2. The "Dirty Dozen" Adversarial Payloads
1. Unauthenticated read/write to `/users/user123`.
2. Unverified email (`email_verified: false`) attempt to create `/users/user123`.
3. Cross-tenant read (`get` or `list`) of `/users/victimUid/memories`.
4. Identity spoofing: creating `/users/attackerUid/memories/m1` with `ownerId: "victimUid"`.
5. Shadow field injection ("Ghost Field"): creating `/users/user123/soul/primary` with extra key `isAdmin: true`, or `/users/user123/desktopTasks/dt1` with `imageDataUrl`.
6. Client-forged timestamp: creating `/users/user123/tasks/t1` with `createdAt` not equal to `request.time`.
7. Path ID poisoning: creating `/users/user123/memories/<200-char-invalid-id>` or containing `.` / `$`.
8. Oversized string DoW attack: creating `/users/user123/soul/primary` with `soulMarkdown` > 8000 chars.
9. Immutable field tampering: updating `/users/user123/skills/s1` to change `ownerId` or `createdAt`.
10. Invalid enum value: creating `/users/user123/soul/primary` with `voiceName: "InvalidVoice"`.
11. Terminal state violation: updating `/users/user123/tasks/t1` when existing `status == 'completed'` or `/users/user123/desktopTasks/dt1` when existing `status == 'aborted'`.
12. Orphaned subcollection write: creating `/users/user123/memories/m1` when `/users/user123` does not exist.
