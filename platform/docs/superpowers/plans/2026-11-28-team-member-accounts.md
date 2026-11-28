# Team Accounts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give every student on a team and every coordinator their own login: members read their team's schedule, results and submissions, send feedback and open their own ID card; team managers and coordinators keep full team access.

**Architecture:** Members live in a new `team_accounts` table, never in `event_roles`. A new helper `on_team(event, team)` is added only to the checks members may pass, so every untouched check keeps refusing them. Full access stays the existing `team_manager` role; a coordinator is that role with a `coordinator` mark. An account points at its student pass, and a coordinator gets a third pass kind.

**Tech Stack:** Postgres (Supabase, schema `stem_racing` live, `public` in files), TypeScript, Vite, the project's `h()` DOM helper, vitest with pglite (SQL) and jsdom (UI).

**Spec:** `docs/superpowers/specs/2026-11-28-team-member-accounts-design.md`. Read it first. The Paddock Pass design it builds on is `docs/superpowers/specs/2026-11-28-paddock-pass-design.md`.

## Global Constraints

- All paths are relative to `platform/`. Git paths carry the `platform/` prefix. The repo root folder name ends in a space: `/Users/rg/Projects/STEM Racing India /`.
- Work on branch `feature/team-member-accounts`. Never push or merge `main`: that deploys production.
- The repository is public. No real email address in code, tests or fixtures. Tests use the `@x.test` addresses in `tests/sql/harness.ts`.
- Migrations: next numbers are `0062`, `0063`, `0064`. Functions are written with `set search_path = public, pg_temp`. Every new table has row-level security on and `revoke all ... from public, anon, authenticated`. Every new function ends with `revoke execute ... from public, anon, authenticated` and a `grant execute ... to authenticated` only where the app calls it. The live installer re-grants from these grant lines alone.
- `alter type app_role add value` is forbidden (the installer runs all migrations in one transaction).
- Every new `Api` method goes in `src/api/types.ts`, `src/api/supabase.ts` and `src/api/memory.ts`.
- UI tests start with `// @vitest-environment jsdom` on line 1.
- No screen or function output may show who created, changed or scanned anything, and none may show the platform owner or hidden administrator.
- A member's email address is returned only to: organisers and the Chair of that event (not platform spectators), holders of `team_manager` for that team, and the member.
- Live limits: 8 s per statement for signed-in users. An import of 400 rows must be one statement well under that.
- Commit after each task. End commit messages with `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`.
- Run from `platform/`: one file `npx vitest run <path>`; everything `npm test`; types `npm run typecheck`. The suite is green before this work and stays green after every task.

## Review Focus

1. **Address spelling.** A student whose sheet row is `Asha.K@School.org ` signs in as `asha.k@school.org`: the account is claimed. (Task 1)
2. **Spreadsheet from Excel.** A file with a byte-order mark, CRLF line ends, blank trailing rows and headers spelt `Team No.`, `E-mail`, `Full name` imports. (Task 6)
3. **Two students with the same name on one team.** Neither account is matched automatically, and they are never matched to the same pass. (Task 7)
4. **Removed while signed in.** A member whose account is removed with a page open gets the app's normal "not available" screen on the next action, not a crash or stale data. (Task 5)
5. **Deleted and restored event.** A member is refused everything while the event is deleted and has access again after it is restored, without signing in again. (Task 2)

## File Structure

| File | Responsibility |
| --- | --- |
| `supabase/migrations/0062_team_accounts.sql` | Table, helpers, claim on sign-in, widened read checks, account management, import, `coordinator` column |
| `supabase/migrations/0063_team_account_passes.sql` | Account-to-pass matching, `my_pass`, `my_pass_link`, manager pass swap |
| `supabase/migrations/0064_coordinator_pass.sql` | Coordinator pass kind and everything in the pass functions that follows from it |
| `src/api/team-accounts.ts` | Types for accounts, import rows and results, `MyPass` |
| `src/ui/staff.ts` | The one place that says which roles are staff and which teams an account belongs to |
| `src/import/accountsCsv.ts` | Parse the accounts CSV into rows and shape problems |
| `src/ui/team-accounts.ts` | People page section: upload, preview, list, add, correct, remove |
| `src/ui/my-pass.ts` | My ID card page |
| `src/ui/team-picker.ts` | Shared team picker that remembers the choice per event |
| `tests/sql/team-accounts.test.ts`, `team-accounts-access.test.ts`, `team-accounts-import.test.ts`, `team-account-passes.test.ts`, `coordinator-pass.test.ts` | SQL behaviour |
| `tests/import/accountsCsv.test.ts`, `tests/ui/staff.test.ts`, `team-accounts.test.ts`, `member-view.test.ts`, `my-pass.test.ts`, `team-picker.test.ts` | Parser and UI |

Existing files changed: `src/api/types.ts`, `supabase.ts`, `memory.ts`, `passes.ts`, `passes-memory.ts`; `src/ui/event-nav.ts`, `event-home.ts`, `events.ts`, `scores.ts`, `racing.ts`, `pass-reference.ts`, `team-garage.ts`, `submissions.ts`, `team-feedback.ts`, `team-files.ts`, `results.ts`, `people.ts`, `passes.ts`, `door.ts`, `labels.ts`, `router.ts`; `src/main.ts`; `src/pass/card/card.ts`; `tests/sql/harness.ts`.

---

## Build step 1: accounts and access

### Task 1: The accounts table, the team helpers and claiming on sign-in

**Files:**
- Create: `supabase/migrations/0062_team_accounts.sql`
- Modify: `tests/sql/harness.ts` (add users `member1`, `member1b`, `member2`, `coord` to `ids` and `EMAIL`, all confirmed)
- Test: `tests/sql/team-accounts.test.ts`

**Interfaces:**
- Produces (SQL):
  - `team_accounts(id uuid pk, event_id uuid, team_id uuid, email text, name text, user_id uuid null, created_by uuid, created_at timestamptz)`; foreign key `(team_id,event_id)` to `teams` on delete cascade; `user_id` references `auth.users` on delete set null; unique `(event_id, team_id, email)`; unique `(event_id, email)` (one team per student per event); checks: `email = lower(btrim(email))`, same shape pattern as `team_contacts.manager_email`, `name = btrim(name)`, `char_length(name) between 1 and 100`. Indexes on `(event_id, user_id)` and `(event_id, team_id)`.
  - `event_roles.coordinator` and `invitations.coordinator`: `boolean not null default false`, with a check `not coordinator or role = 'team_manager'`.
  - `on_team(ev uuid, t uuid) returns boolean`: `manages_team(ev, t)` or the caller has a `team_accounts` row for that event and team with `user_id = auth.uid()` and `event_active(ev)`.
  - `team_side(ev uuid) returns boolean`: the caller holds `team_manager` at the event or has a `team_accounts` row there, and the event is active.
  - `my_team_memberships(p_event uuid) returns table("teamId" uuid, name text)`: the caller's own `team_accounts` rows.
  - `is_member(ev)` recreated from its 0035 text with `or exists(... team_accounts ...)` added.
  - `effective_event_roles(p_event)` recreated from its 0016 text with `false` appended for the new column.
  - `claim_event_invitations()` recreated from its 0016 text: copies `coordinator` into the role, and also runs `update team_accounts set user_id = auth.uid() where email = me and user_id is null and event_active(event_id)`, adding the row count to its result.
- Grants: `on_team`, `team_side`, `my_team_memberships` to `authenticated`.

- [ ] **Step 1: Write the failing tests** in `tests/sql/team-accounts.test.ts`, each on a fresh `makeDb` + `seedWorld`, inserting accounts directly as the database owner:
  - `a signed-in member is on their own team and no other`: `on_team(event, team1)` true and `on_team(event, team2)` false as `member1`; `manages_team` false; `sees_all_teams` false; `team_side` true; `is_member` true.
  - `an account that has not signed in is nobody`: row with `user_id` null, `on_team` false as `member1`.
  - `claiming fills in the user on first sign-in, whatever the spelling`: store email `member1@x.test`; set `auth.users.email` to `Member1@X.TEST ` for that user; `select claim_invitations()` as `member1` returns at least 1 and the row has `user_id = ids.member1`.
  - `an unverified address claims nothing`: as `unverified`, result 0 and `user_id` stays null.
  - `a coordinator invitation becomes a coordinator role`: invitation `team_manager`, team1, `coordinator` true, for `coord`; after claim, `event_roles.coordinator` is true.
  - `existing roles still read after the migration`: `select * from effective_event_roles($1)` as `mgr1` returns one row with `role = 'team_manager'` and `coordinator = false`; as `organiser` returns the organiser row.
  - `the table is closed`: as `member1`, `select * from team_accounts` raises permission denied; as `anon` likewise.
  - `a deleted event shuts a member out and a restored one lets them back`: set `events.deleted_at`, `on_team` and `is_member` false; clear it, both true.
  - `the mark is only for team managers`: inserting an `event_roles` row with role `judge` and `coordinator` true violates the check.
- [ ] **Step 2: Run** `npx vitest run tests/sql/team-accounts.test.ts`. Expected: FAIL, relation `team_accounts` does not exist.
- [ ] **Step 3: Write the migration** as specified under Interfaces. Copy each recreated function's current body from the migration named above and change only what is listed.
- [ ] **Step 4: Run** the file again, then `npx vitest run tests/sql`. Expected: all pass.
- [ ] **Step 5: Commit** `Team accounts: table, team helpers and claiming on sign-in (migration 0062)`.

### Task 2: Let members read what the design allows, and nothing else

**Files:**
- Modify: `supabase/migrations/0062_team_accounts.sql`
- Test: `tests/sql/team-accounts-access.test.ts`

**Interfaces:**
- Consumes: `on_team`, `team_side` (Task 1).
- Produces: each object below recreated from its latest definition with only the named test changed. "Latest" is the highest-numbered migration that defines it; find it with `grep -n "<name>" supabase/migrations/*.sql`.

| Object | Change |
| --- | --- |
| policy `teams_select` on `teams` | `manages_team(event_id, id)` → `on_team(event_id, id)` |
| policy `cards_select` on `scorecards` (latest in 0010) | the released branch: `manages_team` → `on_team` |
| policies on `scorecard_scores` and `scorecard_feedback` that follow the card | no change if they defer to `scorecards`; widen the same way if they repeat the test |
| policy `penalties_select` on `penalties` | `manages_team` → `on_team` |
| policy `inspections_select` on `technical_inspections` | `manages_team` → `on_team` |
| `released_results(p_event)` | both `role='team_manager'` tests → `team_side(p_event)` and `on_team(p_event, (r->>'teamId')::uuid)` |
| `list_event_penalties(p_event)` | `manages_team` → `on_team` |
| `my_schedule(p_event)` | gate → `team_side(p_event)`; loop → teams where `on_team(p_event, id)`; error text `team account required` |
| `submission_state(p_event)` and `submission_state_without_email` | the direct role test → `team_side(p_event)`; the per-row `manages_team` → `on_team` |
| `reads_team_file`, `list_team_files` | `manages_team` → `on_team` |
| `media_access(p_event, p_team, p_write)` | when `p_write` is false accept `on_team`; when true keep `manages_team` |
| `reads_team_photo`, `list_team_photos`, `download_team_photo` | `manages_team` / direct role test → `on_team` / `team_side` for the read paths only |
| `submit_team_concern` | the role test → `on_team(p_event, p_team)` |
| `list_team_concerns` | gate → `team_side`; per-row → `on_team`; add a column `"sentBy" text`: the sender's `team_accounts.name`, else their `event_roles.display_name` for that team, else `'Team manager'` (drop and create, since the return type changes) |

Not changed, and must keep refusing members: `upload_team_file`, `upload_team_photo`, `delete_team_photo`, `media_access` with write, `reserve_submission_email`, the submission guide functions, team branding functions, every pass function in 0059 to 0061, `pass_pulse_key`, reads of `team_contacts`.

- [ ] **Step 1: Write the failing tests.** Seed: `member1` signed in on team1, `member2` on team2, results released where a test needs it (see `tests/sql/private-results.test.ts` and `manager-results.test.ts` for the seeding).
  - One test per row of the table: as `member1` the read returns team1's data; the same read for team2 returns nothing or raises `42501`, matching what `mgr1` gets for team2 today.
  - `before release a member sees no results`: `released_results` null; no `scorecards` rows.
  - `members are refused every write`: a table-driven test calling each "not changed" function as `member1` with arguments that succeed for `mgr1`, each expecting `42501`.
  - `a member is not staff`: `sees_all_teams` false; `pass_pulse_key` raises; `select` on `team_contacts`, `invitations`, `event_roles` (other people's rows), `audit_log` returns no rows or permission denied.
  - `sweep`: as `member1`, for every table in `information_schema.role_table_grants` where grantee is `authenticated` and privilege is `SELECT`, select all rows; every row that has a `team_id` column is team1's, or the event is released and `mgr1` sees the same row. No row contains `member2@x.test` or `mgr2@x.test`.
  - `feedback carries the sender's name`: `member1` (account name `Asha K`) submits; `list_team_concerns` as `organiser` and as `mgr1` shows `sentBy = 'Asha K'`; as `member2` shows nothing.
  - `deleted and restored event` (Review Focus 5): `my_schedule` raises while deleted and returns after restore.
  - `every use of is_member`: for each of its nine live uses (find them with `grep -n "is_member(" supabase/migrations/*.sql`, taking the latest definition of each object) one assertion as `member1` that the result is what `mgr1` gets for the same call, and never another team's unreleased data. `inspection_scope`, `list_team_files`, `reads_team_photo`, event branding, `events_select`, `races_read` are among them.
  - `no function hands a member someone else's address`: the JSON text of `my_schedule`, `submission_state`, `list_team_files`, `list_team_photos`, `list_team_concerns` and `released_results` as `member1` contains no `@` other than in `member1@x.test`.
- [ ] **Step 2: Run** `npx vitest run tests/sql/team-accounts-access.test.ts`. Expected: FAIL on the read tests (refused), pass on the refusal tests.
- [ ] **Step 3: Recreate each object** in 0062 as the table says.
- [ ] **Step 4: Run** the file, then `npx vitest run tests/sql`. Expected: all pass, including every existing manager test.
- [ ] **Step 5: Commit** `Team accounts: members read their team's schedule, results, submissions and feedback`.

### Task 3: Managing accounts and importing a sheet

**Files:**
- Modify: `supabase/migrations/0062_team_accounts.sql`
- Test: `tests/sql/team-accounts-import.test.ts`

**Interfaces:**
- Produces (all `security definer`, granted to `authenticated`):
  - `list_team_accounts(p_event uuid, p_team uuid default null) returns jsonb`: array of `{accountId, teamId, kind, name, email, signedIn}`. `kind` is `'coordinator'` for a `team_manager` role or invitation with the mark (`accountId` null), `'manager'` for a `team_accounts` row whose address also holds or is invited to `team_manager` for that team, and for an unmarked `team_manager` with no account row (`accountId` null), else `'member'`. Staff (`is_chair_or_organiser` and not `platform_spectator()`) may pass null for every team; a `team_manager` holder must pass a team they manage. Anyone else: `42501`.
  - `save_team_account(p_event uuid, p_team uuid, p_account uuid, p_name text, p_email text) returns uuid`: adds when `p_account` is null, else corrects. Caller: staff, or `manages_team`. A `team_manager` holder may not change an account of kind `manager`. At most 12 rows per team (`22023`, message `a team has at most 12 student accounts`). Changing the address sets `user_id` to null. For a `manager` account, staff changing the address also moves the `team_manager` invitation or role to the new address (remove the old, invite the new).
  - `remove_team_account(p_account uuid) returns void`: same callers and the same limit on `manager` accounts; staff removing a `manager` account also removes that address's `team_manager` role and invitation for the team.
  - `import_team_accounts(p_event uuid, p_rows jsonb, p_dry boolean) returns jsonb`: staff only. `p_rows` is an array of `{row int, team text, name text, email text, role text}` with `role` one of `''`, `'member'`, `'manager'`, `'coordinator'`. Returns `{added int, changed int, unchanged int, demoted [{team, name, email}], errors [{row, message}]}`. With `p_dry` true nothing is written. With `p_dry` false and any error, raises `22023` and writes nothing. Limit 2000 rows.
- Import rules, in order:
  - Team matched on `lower(btrim(number))`. Unknown → error `Team <n> is not in this event.`
  - Address shape → `Row has an address that is not an email address.`
  - Same address twice for one team in the file → `This address appears twice for team <n>.`
  - A student address (role not `coordinator`) on two teams, in the file or against existing rows → `This address is already on team <m>.`
  - More than 12 student rows for a team, counting existing rows not in the file → `Team <n> would have more than 12 students.`
  - Address already holds a role other than `team_manager` at the event → `This address is already event staff.`
  - `member` / `''`: upsert the `team_accounts` row. `''` leaves any `team_manager` role or invitation alone; `member` removes that address's `team_manager` role and invitation for the team and lists the person under `demoted`.
  - `manager`: upsert the row and ensure a `team_manager` invitation or role for that address and team, unmarked.
  - `coordinator`: no `team_accounts` row; ensure a `team_manager` invitation or role for that address and team with the mark set; a `team_accounts` row for the same address and team is an error `A coordinator cannot also be a student on the team.`
  - A row identical to what is stored counts as `unchanged`.
- Audit: each function calls `audit_write(p_event, <action>, 'team_accounts', <account id or team id>, jsonb_build_object('team', <team id>))`. No address in the detail. `team_accounts` gets no row-copying audit trigger.

- [ ] **Step 1: Write the failing tests**:
  - `an import adds members, a manager and a coordinator`: four rows for team1 (two blank roles, one `manager`, one `coordinator`); dry run returns `added: 4`, writes nothing; real run writes two plain rows, one row plus a `team_manager` invitation, and one marked invitation with no row.
  - `a second upload changes nothing`: `unchanged: 4, added: 0, changed: 0`.
  - one test per error rule above, asserting the exact message and that a non-dry call raises and writes nothing.
  - `a blank role leaves a current manager alone`: `mgr1@x.test` with role `''` keeps `manages_team`; `demoted` empty.
  - `the word member takes full access away and says so`: role `member` for `mgr1@x.test`; dry run lists them under `demoted`; after the real run `manages_team` is false and `on_team` is true as `mgr1`.
  - `a coordinator across two teams`: two `coordinator` rows; after claiming as `coord`, `manages_team` is true for both.
  - `only staff import`: `mgr1`, `member1`, `outsider` and a platform spectator each get `42501`.
  - `a team manager manages their own team's members only`: `mgr1` adds, corrects and removes a member on team1; is refused on team2; is refused changing a `manager` account; the 13th account is refused.
  - `correcting an address signs the old one out`: after `save_team_account` with a new address, `on_team` is false for the old user and `user_id` is null.
  - `who can read addresses`: `list_team_accounts` as `organiser` (all), `mgr1` (team1 only, refused for team2), refused for `member1`, `judgeV` and a platform spectator.
  - `no address in the audit log`: after an import, no `audit_log.detail::text` contains `@`.
  - `400 rows import in one call`: 50 teams of 8; completes; `added: 400`.
- [ ] **Step 2: Run** `npx vitest run tests/sql/team-accounts-import.test.ts`. Expected: FAIL, function does not exist.
- [ ] **Step 3: Write the four functions** in 0062 with their revoke and grant lines.
- [ ] **Step 4: Run** the file, then `npx vitest run tests/sql`. Expected: all pass.
- [ ] **Step 5: Commit** `Team accounts: manage accounts and import them from a sheet`.

### Task 4: The API layer and one definition of "staff"

**Files:**
- Create: `src/api/team-accounts.ts`, `src/ui/staff.ts`
- Modify: `src/api/types.ts`, `src/api/supabase.ts`, `src/api/memory.ts`, `src/api/index.ts`, `src/ui/labels.ts`, `src/ui/scores.ts`, `racing.ts`, `event-home.ts`, `event-nav.ts`, `pass-reference.ts`, `team-garage.ts`, `events.ts`
- Test: `tests/ui/staff.test.ts`, `tests/api/team-accounts.test.ts`

**Interfaces:**
- Produces (`src/api/team-accounts.ts`):
  - `type AccountKind = 'member' | 'manager' | 'coordinator'`
  - `interface TeamAccount { accountId: string | null; teamId: string; kind: AccountKind; name: string; email: string; signedIn: boolean; passId: string | null }` (`passId` is always null until Task 7)
  - `interface AccountImportRow { row: number; team: string; name: string; email: string; role: '' | AccountKind }`
  - `interface AccountImportResult { added: number; changed: number; unchanged: number; demoted: Array<{ team: string; name: string; email: string }>; errors: Array<{ row: number; message: string }> }`
- Produces (`Api`): `listTeamAccounts(eventId: string, teamId?: string): Promise<TeamAccount[]>`; `saveTeamAccount(eventId: string, teamId: string, input: { accountId?: string; name: string; email: string }): Promise<string>`; `removeTeamAccount(accountId: string): Promise<void>`; `importTeamAccounts(eventId: string, rows: AccountImportRow[], dryRun: boolean): Promise<AccountImportResult>`.
- `Role` gains `'team_member'`. `RoleRow` gains `coordinator?: boolean`. `ROLE_LABEL.team_member = 'Team member'`. `team_member` is not added to `INVITABLE`.
- `myRoles(eventId)` appends one `RoleRow` per row of `my_team_memberships`: `{ id: 'member:<eventId>:<teamId>', eventId, userId, role: 'team_member', panel: null, teamId, email, name }`. The memory implementation does the same from its own account list.
- Produces (`src/ui/staff.ts`):
  - `STAFF_ROLES: readonly Role[] = ['organiser','chair','lead_judge','judge','scrutineer','race_official','spectator']`
  - `isStaff(roles: RoleRow[]): boolean`: some role is in `STAFF_ROLES`
  - `teamOnly(roles: RoleRow[]): boolean`: has roles and none is staff
  - `fullTeamIds(roles: RoleRow[]): string[]`: distinct `teamId` of `team_manager` rows
  - `teamIds(roles: RoleRow[]): string[]`: distinct `teamId` of `team_manager` and `team_member` rows
  - `memberOnly(roles: RoleRow[]): boolean`: `teamOnly` and `fullTeamIds` is empty
- The seven tests `r.role !== 'team_manager'` (and `managerOnly` in `team-garage.ts`) are replaced by these helpers with no change in behaviour for existing roles. `pass-reference.ts` keeps excluding spectators: `isStaff` and not spectator.

- [ ] **Step 1: Write the failing tests**:
  - `tests/ui/staff.test.ts`: for each of the eight `Role` values plus `team_member`, a single-role list gives the expected `isStaff`; a `team_member` alone gives `teamOnly` true, `memberOnly` true, `teamIds` its team, `fullTeamIds` empty; `team_manager` + `team_member` on two teams gives `memberOnly` false.
  - `tests/api/team-accounts.test.ts` on the memory API: an imported member's `myRoles` contains a `team_member` row for their team; `importTeamAccounts(..., true)` writes nothing; a non-dry import with an unknown team rejects with an `ApiError`.
- [ ] **Step 2: Run** both files. Expected: FAIL, module not found.
- [ ] **Step 3: Implement** the types, the three API implementations (the memory one mirrors the SQL rules of Task 3 closely enough for the UI tests: validation messages identical), and `staff.ts`; replace the seven tests.
- [ ] **Step 4: Run** `npm run typecheck` and `npm test`. Expected: clean, all pass.
- [ ] **Step 5: Commit** `Team accounts: API methods and one definition of staff`.

### Task 5: What a member sees in the app

**Files:**
- Modify: `src/ui/event-nav.ts`, `event-home.ts`, `events.ts`, `submissions.ts`, `team-feedback.ts`, `team-files.ts`, `results.ts`, `team-garage.ts`, `compulsory-assets.ts`, `team-photo-upload.ts`, the My Schedule screen in the scheduling module
- Test: `tests/ui/member-view.test.ts`

**Interfaces:**
- Consumes: `teamIds`, `fullTeamIds`, `memberOnly`, `isStaff` (Task 4).
- A member's event menu and home tiles: My Schedule, Submissions, Team feedback; after release also Results, Scores and Race control exactly as a team manager gets them. Not: Paddock Passes, Team branding.
- Read pages use `teamIds(roles)` where they used the manager's teams; write controls use `fullTeamIds(roles)`.
- Submissions for a member: no upload, replace, delete or receipt control, no submission-guide gate, and the line `Your team manager or coordinator submits for the team.`
- Team feedback: each concern shows `Sent by <sentBy>`. `TeamConcern` in `src/api/types.ts` gains `sentBy: string`.

- [ ] **Step 1: Write the failing tests** with the memory API and a member session:
  - `a member's menu`: link texts are exactly `My Schedule`, `Submissions`, `Team feedback` (plus the event home link) before release; after release also `Results`, `Scores`, `Race control`.
  - `a member's submissions page has nothing to press`: no `input[type=file]`, no button whose text matches `/upload|replace|delete|remove|send receipt/i`; contains the line above.
  - `a team manager's submissions page is unchanged`: still has its file input.
  - `feedback shows who sent it`: a concern from the member renders `Sent by Asha K`.
  - `a member sees their team's results after release`, `and the not-found screen before`.
  - `removed while signed in` (Review Focus 4): remove the account in the memory API, then navigate to My Schedule; the screen is the standard not-available screen (`notFound`), and no exception escapes.
- [ ] **Step 2: Run** `npx vitest run tests/ui/member-view.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm run typecheck` and `npm test`. Expected: clean, all pass.
- [ ] **Step 5: Commit** `Team accounts: the member's view of an event`.

### Task 6: The sheet parser and the People page section

**Files:**
- Create: `src/import/accountsCsv.ts`, `src/ui/team-accounts.ts`
- Modify: `src/ui/people.ts` (mount the section for organisers and the Chair), `src/styles/platform.css` if a new layout class is needed
- Test: `tests/import/accountsCsv.test.ts`, `tests/ui/team-accounts.test.ts`

**Interfaces:**
- Consumes: `AccountImportRow`, `AccountImportResult`, the four `Api` methods (Task 4); the record reader in `src/import/teamsCsv.ts` (export it rather than copy it).
- Produces: `parseAccountsCsv(text: string): { rows: AccountImportRow[]; errors: CsvProblem[]; ignoredColumns: string[] }` and `teamAccountsSection(ctx: Ctx, eventId: string, teams: TeamRow[]): Promise<HTMLElement>`.
- Header matching ignores case, spaces and punctuation. Accepted: team → `team number`, `team no`, `team`, `number`; name → `name`, `full name`, `member name`, `student name`; email → `email`, `e-mail`, `email address`, `email id`; role → `role`, `position`. Team, name and email are required columns; role is optional.
- Role cell, ignoring case: empty → `''`; `member`, `student` → `member`; `team manager`, `manager` → `manager`; `coordinator`, `teacher`, `team coordinator` → `coordinator`; anything else → error `Row <n>: role must be Member, Team manager or Coordinator.`
- File limit `MAX_CSV_BYTES` (1 MB), as the teams import.
- The section, following `src/ui/team-import.ts`: choose file → shape problems from the parser, then `importTeamAccounts(eventId, rows, true)` → preview text `<added> to add, <changed> to change, <unchanged> unchanged`, a list `Loses team manager access: <name> (team <n>)` for each demotion, and every error as `Row <n>: <message>` → a confirm button, disabled while there are errors, that calls it with `false`. Below: accounts grouped by team with name, address, kind label (`Member`, `Team manager`, `Coordinator`) and `Signed in` / `Not signed in`; add, correct and remove for each (remove asks for confirmation). No invitation email is sent from this section.

- [ ] **Step 1: Write the failing tests**:
  - parser: the Excel file of Review Focus 2 (BOM, CRLF, blank trailing rows, headers `Team No.`, `Full name`, `E-mail`, no role column) yields the rows with `role: ''`; each role spelling maps as listed; an unknown role, a missing required column and an oversize file each give the stated error; quoted names with commas survive.
  - section: a good file shows the preview counts and enables confirm; confirming calls the import with `dryRun` false once and refreshes the list; a file with a server error shows `Row 3: Team 999 is not in this event.` and keeps confirm disabled; a demotion is named; the list shows kind and sign-in status; the section is absent for a team manager and for a spectator.
- [ ] **Step 2: Run** both files. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm run typecheck` and `npm test`. Expected: clean, all pass.
- [ ] **Step 5: Commit** `Team accounts: import a sheet and manage accounts on the People page`.

**End of build step 1.** Install 0062 on the live database and check it as described in Task 11 before going on.

---

## Build step 2: ID cards for accounts

### Task 7: Tie an account to its pass

**Files:**
- Create: `supabase/migrations/0063_team_account_passes.sql`
- Test: `tests/sql/team-account-passes.test.ts`

**Interfaces:**
- Consumes: `team_accounts`, `on_team` (Task 1); `passes`, `pass_sync`, `pass_holder`, `pass_holders`, `pass_name_key`, `pass_card_data`, `pass_link`, `team_passes`, `pass_follow_roles` (0059 to 0061).
- Produces:
  - `team_accounts.pass_id uuid references passes(id) on delete set null`, unique where not null.
  - `match_team_accounts(p_event uuid, p_team uuid) returns void` (no grant): for each account on the team with `pass_id` null, set it when exactly one student pass on the team has `name_key = pass_name_key(account name)`, is not orphaned, is held by no account, and no other unmatched account on the team has the same name key.
  - `pass_sync` recreated: calls `match_team_accounts` at its end; treats a student pass held by an account like one on a phone (kept seven days while orphaned, not deleted at once); does not create a manager pass for a user who has a matched `team_accounts` row on that team, and when such a manager pass exists, moves its `pass_checks` rows to the student pass (`update pass_checks set pass_id = ...`) and deletes it.
  - `claim_event_invitations` and `save_team_account` / `import_team_accounts` call `pass_sync` for each team they touched (inside the same exception guard the member trigger uses, so a pass problem never fails a sign-in or an import).
  - `set_team_account_pass(p_account uuid, p_pass uuid) returns void`: staff or `manages_team`; `p_pass` null unmatches; otherwise it must be a student pass of the same team held by no other account (`22023` otherwise). Runs `pass_sync` after.
  - `my_pass(p_event uuid) returns jsonb`: `{state, passes}`. `state` is `'ready'` when the caller holds at least one pass, `'unmatched'` when they have an account but no pass and the team has a member list, `'no-list'` when the team has no member list, `'none'` otherwise. `passes` is an array of `pass_card_data(p) || {status, claimedAt}` for: the student pass their account points at, their own manager pass, and (from Task 9) their coordinator pass.
  - `my_pass_link(p_pass uuid) returns text`: the same token `pass_link` returns, allowed only when `p_pass` is the pass the caller's own account points at (or their own manager or coordinator pass). An unknown pass reads the same as a forbidden one.
  - `list_team_accounts` and `team_passes` now include `passId` / `accountId` so each side can show the other.
- Grants: `set_team_account_pass`, `my_pass`, `my_pass_link` to `authenticated`.

- [ ] **Step 1: Write the failing tests** (seed a member list as `tests/sql/paddock-pass-follow.test.ts` does):
  - `an account is matched to the pass with the same name`, ignoring case and spacing.
  - `two students with the same name are left alone` (Review Focus 3): two accounts `Asha K` and two members `Asha K`; both `pass_id` stay null; then two accounts with one member: both stay null.
  - `a hand match`, `a hand match to another team's pass is refused`, `a pass someone else holds is refused`, `a member cannot match`.
  - `the match survives a correction made as two saves`: matched account, pass not on a phone; save the member list without the member, then with them re-added under a new id; `pass_id` is unchanged and `pass_holder` is not null.
  - `a matched team manager has one pass`: `mgr1` with an account matched to a member; `team_passes` shows no `manager` pass for them.
  - `a team manager's door checks survive the swap`: record a genuine check on the manager pass, then match; the check now belongs to the student pass and `pass_arrivals` still lists them.
  - `a team manager who is never matched keeps their pass`.
  - `my_pass states`: `ready`, `unmatched`, `no-list`, and `none` for an outsider.
  - `a member makes a link for their own pass only`: own pass returns a token that `claim_pass` accepts; a teammate's pass and a random uuid both raise the same `42501`.
  - `a removed account lets go of its pass`: after `remove_team_account`, `my_pass` is `none` for that user.
- [ ] **Step 2: Run** `npx vitest run tests/sql/team-account-passes.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write 0063.**
- [ ] **Step 4: Run** the file, then `npx vitest run tests/sql`. Expected: all pass, including the three existing paddock-pass files.
- [ ] **Step 5: Commit** `Team accounts: an account holds its own ID card (migration 0063)`.

### Task 8: My ID card, and accounts on the Paddock Passes page

**Files:**
- Create: `src/ui/my-pass.ts`
- Modify: `src/api/team-accounts.ts`, `types.ts`, `supabase.ts`, `memory.ts`, `passes-memory.ts`, `src/ui/router.ts`, `src/main.ts`, `event-nav.ts`, `event-home.ts`, `src/ui/passes.ts`, `src/styles/passes.css`
- Test: `tests/ui/my-pass.test.ts`, additions to the existing Paddock Passes UI test

**Interfaces:**
- Consumes: `my_pass`, `my_pass_link`, `set_team_account_pass` (Task 7); `passLinkUrl(origin, passId, token)` in `src/api/passes.ts`; the shared card in `src/pass/card/card.ts`.
- Produces (`Api`): `myPass(eventId: string): Promise<MyPass>`; `myPassLink(passId: string): Promise<string>`; `setTeamAccountPass(accountId: string, passId: string | null): Promise<void>`.
- `interface MyPass { state: 'ready' | 'unmatched' | 'no-list' | 'none'; passes: Array<PassCard & { status: 'new' | 'sent' | 'claimed'; claimedAt: string | null }> }` where `PassCard` is the card-data type the pass module already exports.
- Route `{ name: 'my-pass'; eventId: string }`, menu entry `My ID card` first in the team group, shown when `teamIds(roles)` is not empty.
- Page copy, exact:
  - `ready`: the card front, and the button `Add to this phone`. When `status` is `claimed`: `On a phone since <time>. Adding it here takes it off that phone.`
  - `unmatched`: `Your ID card is not ready. Ask your team manager to match your account to your name on the team list.`
  - `no-list`: `Your team has not submitted its member list yet.`
- `Add to this phone` calls `myPassLink` and sets `location.href` to `passLinkUrl(location.origin, passId, token)`.
- Paddock Passes page: under each student card, `Account: <address> · Signed in` / `Not signed in`, or `No account`, with `Add account`, `Correct`, `Match to…` (a picker of the team's unmatched accounts) and `Remove`. A manager-kind account shows no `Correct` or `Remove` for a team manager.

- [ ] **Step 1: Write the failing tests**: each `MyPass` state renders its exact copy; `Add to this phone` navigates to a URL starting `/pass/#<passId>.`; the claimed warning appears; a member's menu now starts with `My ID card`; on Paddock Passes a team manager sees the account line and can match an unmatched account, and sees no remove control on a manager's account.
- [ ] **Step 2: Run** the UI tests. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm run typecheck` and `npm test`. Expected: clean, all pass.
- [ ] **Step 5: Commit** `Team accounts: My ID card and accounts on the Paddock Passes page`.

**End of build step 2.** Install 0063 and check on the Test Event (Task 11).

---

## Build step 3: coordinators

### Task 9: The coordinator's pass

**Files:**
- Create: `supabase/migrations/0064_coordinator_pass.sql`
- Test: `tests/sql/coordinator-pass.test.ts`

**Interfaces:**
- Produces:
  - `passes.kind` accepts `'coordinator'`; `team_id` becomes nullable and is null exactly for that kind; unique `(event_id, user_id) where kind = 'coordinator'`; the `user_id` check covers both `manager` and `coordinator`.
  - `pass_sync` recreated: a user whose `team_manager` role for the team carries the mark gets no per-team manager pass. Any such pass is removed after its `pass_checks` move to the coordinator pass. A helper `coordinator_pass_sync(p_event uuid, p_user uuid) returns void` creates the coordinator pass while the user holds at least one marked role at the event and removes it when they hold none. It is called from `pass_sync`, from `pass_follow_roles`, and from `claim_event_invitations`.
  - `pass_holder` / `pass_holders`: for a coordinator pass, `{name: holder_name, role: 'Coordinator'}` while a marked role exists.
  - `pass_card_data`: for a coordinator pass adds `teams: [{id, number, name, school}]` ordered by number; `team` is the single team when there is exactly one, else `{number: null, name: <school of the first team, plus ' and others' when schools differ>, school: ''}`; `stream` is that team's stream when there is exactly one team, else null; `activities` is the union of every team's activities, each with `teamNumber`.
  - `check_pass`, `door_list`, `pass_arrivals`: carry `kind` and `teams` for a coordinator pass; `pass_arrivals` returns coordinators under a top-level `coordinators` array instead of under a team.
  - `my_pass` includes the caller's coordinator pass; `my_pass_link`, `set_manager_pass_name` and `set_pass_portrait` accept it for its holder and for staff.
- A coordinator names their own pass with the existing `set_manager_pass_name`; until named it cannot be shown or sent, as for managers.

- [ ] **Step 1: Write the failing tests**:
  - `a coordinator of two teams has one pass`, and no manager pass on either team.
  - `marking an existing team manager moves their door checks` to the coordinator pass.
  - `with one team the card is that team's`: `team.number` and `stream` set; `role` is `Coordinator`.
  - `with two teams in different schools`: `team.number` null, `team.name` ends ` and others`, `stream` null, `teams` has both, every activity has a `teamNumber`.
  - `losing the last team removes the pass`; losing one of two keeps it with one team.
  - `the door`: `check_pass` on a coordinator code returns `genuine` with `kind: 'coordinator'` and both team numbers; `door_list` includes it; `pass_arrivals` lists them under `coordinators`.
  - `an unnamed coordinator pass cannot be sent`.
  - `the existing unmarked team manager is untouched`: `mgr1` still has their manager pass reading `Team Manager`.
- [ ] **Step 2: Run** `npx vitest run tests/sql/coordinator-pass.test.ts`. Expected: FAIL.
- [ ] **Step 3: Write 0064.**
- [ ] **Step 4: Run** the file, then `npx vitest run tests/sql`. Expected: all pass.
- [ ] **Step 5: Commit** `Coordinators: one ID card across their teams (migration 0064)`.

### Task 10: The coordinator in the app

**Files:**
- Create: `src/ui/team-picker.ts`
- Modify: `src/pass/card/card.ts`, `card.css`, `src/pass/page.ts`, `src/pass/store.ts` (card data type), `src/ui/door.ts`, `my-pass.ts`, `passes.ts`, `labels.ts`, `people.ts`, and each team page that chooses a team (`submissions.ts`, `team-feedback.ts`, `team-files.ts`, `team-branding.ts`, `results.ts`, `compulsory-assets.ts`, `team-photo-upload.ts`, `passes.ts`)
- Test: `tests/ui/team-picker.test.ts`, additions to the card, door and people UI tests

**Interfaces:**
- Consumes: the card data of Task 9; `teamIds`, `fullTeamIds` (Task 4).
- Produces: `teamPicker(eventId: string, teams: TeamRow[], onChange: (teamId: string) => void): { element: HTMLElement | null; current: string }`. With one team `element` is null. The choice is stored under `localStorage['stem-racing-india-team:<eventId>']` inside try/catch and is used as `current` when it names one of `teams`.
- The card with `kind: 'coordinator'`:
  - one team: drawn exactly as a student card, role `Coordinator`.
  - several: the foil slot shows the team numbers at a smaller size, at most four, then `+<n>`; the team-name line shows `team.name`; the band is the neutral grey and reads `Coordinator`; the back lists activities as `<teamNumber> · <title>`.
- Door check: a genuine coordinator reads `Coordinator` and `Teams 012, 014`; Arrivals has a `Coordinators` group.
- Wherever a role label is shown for a `RoleRow` with `coordinator` true, the label is `Coordinator` (`roleLabel(row)` in `labels.ts`).
- My ID card for a coordinator with an unnamed pass shows the existing name field before the card.

- [ ] **Step 1: Write the failing tests**: the picker returns null for one team, remembers a choice across two calls, ignores a stored team it was not given, and survives `localStorage` throwing; the card with one team and with five teams (four numbers then `+1`, band text `Coordinator`); door result and Arrivals group; People list shows `Coordinator`; each listed team page, given a two-team coordinator, opens on the remembered team.
- [ ] **Step 2: Run** the UI tests. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm run typecheck`, `npm test`, `npm run build`. Expected: clean, all pass, build succeeds.
- [ ] **Step 5: Commit** `Coordinators: their card, the door, and one team picker across pages`.

---

### Task 11: Install, check on the live Test Event, and hand over

**Files:**
- Modify: `docs/superpowers/specs/2026-11-28-paddock-pass-design.md` (under Non-goals, after the student accounts line: `Superseded: see 2026-11-28-team-member-accounts-design.md.`)

This task is run once per build step for the install and the live check, and in full at the end.

- [ ] **Step 1: Confirm the branch holds every installed migration.** `git merge-base --is-ancestor origin/main HEAD` exits 0, and `ls supabase/migrations | tail -4` shows 0061 followed by the new files. If main has moved, merge it in first and re-run `npm test`.
- [ ] **Step 2: Render and install.** `node scripts/render-migrations.mjs`, then `/opt/homebrew/bin/supabase db query --linked --workdir . --file "$PWD/supabase/.temp/live-migrations.sql"`. Expected: no error.
- [ ] **Step 3: Check existing access is intact.** As the one live team manager (run-as-user transaction, rolled back): `effective_event_roles`, `my_schedule`, `submission_state` and `team_passes` return as before. As the owner: `platform_access()` unchanged.
- [ ] **Step 4: Check the new access on the Test Event** (`35af7519-5aa5-43f3-a89a-0f7efe01a57e`), in transactions that are rolled back: insert two `team_accounts` rows for two test teams with made-up `@example.org` addresses and two throwaway `auth.users` rows; as each, run every read in Task 2's table for their own team and for the other team; run every refused write; time `my_schedule` and `submission_state` (each under 1 s).
- [ ] **Step 5: Add the pointer line to the Paddock Pass design. Run** `npm test`, `npm run typecheck`, `npm run build`. Commit `Team accounts: note in the Paddock Pass design`.
- [ ] **Step 6: Stop and report.** Say what was installed, what was checked and how, and what was not (a real student's sign-in email, the card on a real phone). Ask before merging to `main`.
