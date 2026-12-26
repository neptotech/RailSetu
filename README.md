# RailSetu

A railway ticket reservation system: search trains, hold seats, pay through a simulated gateway, get a PNR, cancel
with a refund. Many people can book at once and no berth is ever sold twice.

**Live site:** https://railsetudemo.netlify.app

METIS Winter Project, IIT Gandhinagar. Not affiliated with Indian Railways or IRCTC.

**Built with** Node.js, PostgreSQL, and plain HTML, CSS and JavaScript. Hosted on Netlify with a Neon database, both
on free plans.

## For evaluators

- **Passenger side:** on the live site choose **Sign in**, then **Passenger demo**. No password is needed.
- **Admin console and Test Lab:** you can test these as well. Sign in with `admin@railsetu.test`. The password is not
  shared here; if you are interested, please contact me by IITGN email or phone and I will send it to you.

## Documents

| Document | Contents |
| --- | --- |
| [Feature guide (PDF)](docs/RailSetu-Feature-Guide.pdf) | Start here: every page and admin tab in labelled screenshots, and where each requirement is covered |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Architecture, database, concurrency, reliability, security |
| [docs/API.md](docs/API.md) | Every endpoint and error code |
| [docs/evidence/README.md](docs/evidence/README.md) | Results and logs of the 13 test scenarios, and the strategy comparison |
| [docs/evidence/LOADTEST.md](docs/evidence/LOADTEST.md) | Load test results |

## Run it on your computer

You need Node.js 22 or newer, and Docker.

```bash
npm install
cp .env.example .env
npm run db:up
npm run dev
```

Open http://localhost:8888. Tables and demo accounts are created on the first start. The sign-in page has buttons for
the demo passenger and the demo administrator; both accounts are defined in `server/seed.js`.

After a restart of the computer, start the database again with `docker start railsetu-pg`.

## Reproduce the evidence

| Command | What it does |
| --- | --- |
| `npm test` | All automated tests |
| `npm run evidence` | Runs the 13 scenarios and compares the concurrency strategies. Writes `docs/evidence/` |
| `npm run loadtest` | 40 users for 15 seconds against two servers sharing one database |
| `npm run docs:api` | Regenerates `docs/API.md` |

Or sign in as the administrator, open **Test Lab** and press **Run all tests**. Tests use temporary schemas and never
touch real bookings.

| The brief asks for | Scenario |
| --- | --- |
| Concurrent booking of the same seats | T1, T2, T11, T13 |
| Hold expiry | T3 |
| Duplicate confirmation | T4 |
| Timeouts, retries and interruptions | T5, T6 |
| Cancellation and inventory release | T7, T8 |
| Authorization checks | T9 |
| Extensions: limits, waitlist, charting refunds | T8, T10, T12 |

## Put it online

You do not need a server of your own. Neon runs PostgreSQL, and Netlify runs the API only when a request arrives.
Docker is only for your computer.

1. **Database.** Create a free account and project at [neon.com](https://neon.com). Choose the region **AWS US East 2
   (Ohio)**, which is where Netlify runs functions by default. Copy the **pooled** connection string and change
   `sslmode=require` to `sslmode=verify-full`.
2. **Code.** Push this folder to a GitHub repository. `.env` is ignored by git; keep it that way.
3. **Site.** In [Netlify](https://app.netlify.com), import the repository. The settings come from `netlify.toml`.
   Before the first deploy, add these environment variables:

   | Variable | Value |
   | --- | --- |
   | `DATABASE_URL` | The Neon connection string |
   | `ADMIN_PASSWORD` | A password of your own for the administrator |

4. **Deploy.** The build creates the tables and accounts. Open `/api/health` on your site to check the database, then
   run the Test Lab.

Set `ADMIN_PASSWORD` on a public site. Without it, any visitor can sign in as the administrator and reset the data.
With it, the one-click administrator button disappears, so give the password to your evaluator.

After a quiet period the first request takes a little longer, because the free database goes to sleep.

## Folders

```text
public/              website: pages, styles, code shared with the server
server/              API and reservation engine
server/lab/          evidence scenarios
db/schema.js         database tables and constraints
netlify/functions/   entry points for Netlify
scripts/             database setup, evidence, load test, API docs
tests/               automated tests
docs/                documentation and evidence
```
