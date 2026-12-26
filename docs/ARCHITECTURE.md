# Architecture and database overview

## Overview

```mermaid
flowchart LR
  B[Browser<br/>static ES modules] -->|JSON over HTTPS| F[Netlify Function<br/>or local Node server]
  F --> H[http.js + routes.js<br/>sessions, roles, errors]
  H --> E[engine.js<br/>holds, payments, bookings]
  E --> I[inventory.js<br/>every seat change]
  I --> P[(PostgreSQL<br/>Neon or Docker)]
  E --> P
  S[Hourly function<br/>or local timer] --> E
```

The API is one function from `Request` to `Response` ([server/http.js](../server/http.js)). Netlify, the local
server, the tests and the Test Lab all call that same function, so the tests cover the code that is deployed.

| Part | Responsibility |
| --- | --- |
| `public/` | User interface. Shows data and sends requests; it decides nothing |
| `server/routes.js` | One table of endpoints, each with its access level |
| `server/engine.js` | Holds, payments, confirmation, cancellation, recovery |
| `server/inventory.js` | The only code that changes seats. Contains the concurrency strategies |
| `server/consistency.js` | Independent audit of the stored data (8 invariants) |
| `server/lab/` | Evidence scenarios, shared by `npm test`, `npm run evidence` and the Test Lab page |
| `db/schema.js` | Tables, constraints and indexes |

The timetable, fares and coach layouts are fixed sample data in `public/shared/reference.js`, used by both the
browser and the server. Everything that changes is in PostgreSQL. No server memory is needed for correctness.

## Database

```mermaid
erDiagram
  users ||--o{ holds : makes
  users ||--o{ sessions : has
  inventory ||--o{ holds : "for"
  inventory ||--o{ seat_allocations : contains
  holds ||--o{ seat_allocations : reserves
  holds ||--o{ payments : "paid by"
  holds ||--o| bookings : becomes
  bookings ||--|{ booking_passengers : lists
  bookings ||--o{ seat_allocations : occupies
  bookings ||--o{ refunds : has
  bookings ||--o{ booking_events : logs
```

| Table | Purpose |
| --- | --- |
| `inventory` | One row per train run and class. The unit of locking, with a version number |
| `seat_allocations` | Which berth is taken over which part of the route |
| `holds` | `HELD`, then `CONSUMED`, `EXPIRED` or `RELEASED`; keeps the journey, passengers and fare |
| `payments` | `INITIATED`, `PENDING`, `CAPTURED`, `FAILED` or `REFUNDED` |
| `bookings`, `booking_passengers` | The PNR, and each passenger as confirmed, waitlisted or cancelled |
| `refunds`, `booking_events` | Refund records and the ticket timeline |
| `idempotency_keys` | The first response to each request key |
| `users`, `sessions` | Accounts and hashed session tokens |
| `rate_limits`, `audit_log`, `settings` | Limits shared by all servers, audit trail, runtime settings |

The rules that matter most are database constraints, so a bug in the application cannot break them:

- `no_double_booking`: an exclusion constraint. Two rows for the same berth cannot overlap in route segment.
- `payments_one_live`: a hold has at most one live payment.
- `bookings.hold_id` and `bookings.payment_id` are unique: one hold or payment makes at most one booking.

A berth is allocated per segment. If a passenger leaves at Agra, the berth can be sold again from Agra.

## Booking flow

```mermaid
sequenceDiagram
  participant P as Passenger
  participant A as API
  participant D as PostgreSQL
  P->>A: POST /holds
  A->>D: lock inventory, check, insert hold and berths
  A-->>P: hold with expiry time
  P->>A: POST /payments, then /simulate
  A-->>P: captured, declined or timed out
  P->>A: POST /bookings
  A->>D: lock inventory, check hold and payment, write booking
  A-->>P: PNR
```

## Concurrency control

Every seat change goes through `Inventory.change`, in one transaction, using one of these strategies:

| Strategy | How it works | Used for |
| --- | --- | --- |
| Pessimistic | Lock the inventory row; others queue | Default |
| Optimistic | Read without a lock, check the version before writing, retry if it changed. Locks after 6 losses, so no request starves | Selectable by an administrator |
| Constraint only | No lock; rely on the exclusion constraint | Test Lab only |
| None | No protection at all | Test Lab only, to show the test detects double booking |

Pessimistic is the default because it never wastes work under contention: each request does its work once. The lock
covers one class on one train run, so different trains do not wait for each other. Measurements are in
[evidence/README.md](evidence/README.md) and [evidence/LOADTEST.md](evidence/LOADTEST.md).

## Reliability

| Problem | What happens |
| --- | --- |
| Hold expires | Expired holds are ignored on every read, so seats are free at once even before clean-up runs |
| Request sent twice | The idempotency key is saved in the same transaction as the work; the repeat gets the first response |
| Duplicate confirmation without a key | The hold is already consumed, so the existing booking is returned |
| Gateway timeout | The payment is `PENDING`. The page polls until it settles, then confirms |
| Browser closed after paying | The recovery worker completes the booking, or refunds if the hold has ended |
| Server crash | The transaction rolls back; nothing is half-written |
| Payment captured after the hold expired | Refunded automatically |

Serverless hosting has no always-on worker. Traffic triggers clean-up in the background, at most every 5 seconds
per instance, and an hourly function covers quiet periods. A more frequent schedule would keep the free database
awake and use up its monthly allowance. Correctness does not depend on when clean-up runs, but on a site with no
visitors a paid, unconfirmed booking can wait up to an hour before it is completed or refunded.

## Waitlist

When a class is sold out, a passenger can book a waitlisted ticket. Each cancellation allocates freed berths in
queue order, within the same transaction. A passenger is skipped only if no free berth covers their segment. At
charting, 4 hours before departure, anyone still waiting is refunded in full.

## Security

- Passwords are hashed with scrypt. Session tokens are random, and only their SHA-256 hash is stored.
- The session cookie is `HttpOnly`, `SameSite=Lax`, and `Secure` over HTTPS. Cross-site writes are refused.
- Access is checked on the server for every endpoint, including ownership of holds, payments and bookings.
- All SQL uses parameters. User text is escaped in the page, and the content security policy blocks inline scripts.
- Sign-in, registration, PNR lookup and holds are rate limited. PNR status shows masked names.

## Known limits

- Payments, trains and fares are simulated.
- There is no email verification or password reset.
- Live updates use polling, because Netlify Functions cannot keep a connection open for long.
