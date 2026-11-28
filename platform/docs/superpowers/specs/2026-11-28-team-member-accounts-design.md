# Team accounts: a login for every student and coordinator

Status: draft for the user's approval · 28 November 2026

## Why

Today one person per team can sign in: the team manager. Everyone else on the team sees the platform over that
person's shoulder. Regionals are dropping printed ID cards for the Paddock Pass, and a student should be able to
open their own card, check their team's schedule and results, and raise feedback with the event without borrowing
the manager's login.

Registration already collects an email address for every team member and for the team's coordinator. This change
puts those addresses to work.

## Who is who

The user's words, which this design follows:

- **Coordinator.** The adult in charge, usually a teacher. She has her own email address and may look after several
  teams.
- **Team manager.** A student: the head of the team, and one of the names on the team's member list.
- **Member.** Every other student on the team.
- **Parents.** Their addresses are collected at registration. The platform does nothing with them.

## What the platform already holds

- **Full team access is one thing:** an `event_roles` row with role `team_manager` for that team. Several accounts
  can hold it for one team, and one account can hold it for several teams. Both already work in the database.
- **Thirty-odd live checks rely on it.** `manages_team(event, team)` and direct `role='team_manager'` tests guard results,
  schedules, submissions, uploads, feedback, branding and passes.
- **"Not a team manager" means staff.** `sees_all_teams` and seven places in the app treat any role other than
  `team_manager` as event staff. A new kind of role would count as staff wherever one of these was missed.
- **The team list has no accounts.** `team_media_details.members` holds up to 12 students per team with an id, name,
  role and portrait. No email addresses.
- **The Paddock Pass exists** (migrations 0059 to 0061, on main). Each student on the team list has a pass, which
  follows the student when the list is corrected. Students receive it through a single-use link from the team
  manager, because they have no accounts. Each team manager has a separate pass with a name they type themselves.
- **Sign-in is by email link or code.** On each sign-in the platform claims whatever was waiting for that address
  (`claim_invitations`).
- **Organisers already import teams from a CSV** with a preview and a confirm step (`src/ui/team-import.ts`).

## Goals

- Every student on a team and every coordinator signs in with their own email address.
- A member can do five things: open their own ID card, see their team's results, see their team's schedule, look at
  their team's submissions, and send feedback to the event.
- The team manager and the coordinator keep everything a team manager can do today.
- A coordinator works across all her teams from one login and carries one ID card.
- The team manager's ID card is their own entry on the team list, not a second card.
- Organisers load the addresses from a spreadsheet. The team manager or coordinator can correct their own team's.

## Non-goals

- Accounts for parents.
- Members uploading, replacing or deleting anything.
- Self sign-up. An address that is not on an event's list gets nothing.
- Emailing results or receipts to every member. Those still go to the team's contact address.
- Invitation emails to students (see "Emails" below).
- Passes for judges, officials and organisers.

## Anti-goals

- A member who can change anything about the team, or see anything about another team that a team manager could
  not.
- A check somewhere that mistakes a member for event staff.
- A student's email address shown to other students, other teams, spectators, or committed to this public
  repository.
- Any screen that shows the hidden owner or the hidden administrator.
- An existing team manager losing access because of this change, or losing their ID card without being told how to
  get the new one.

## Decisions made with the user

| Question | Decision |
| --- | --- |
| Who gets an account | Every student on the team, and the coordinator. Not parents |
| What a member can do | Own ID card, results, team schedule, submissions (view only), feedback to the event |
| What stays with the manager | Everything else |
| Who the team manager is | A student on the team list, with full powers |
| What the coordinator can do | Everything the team manager can, for each of her teams |
| Coordinator's ID card | Her own. One card, listing her teams |
| How addresses arrive | Organisers upload a spreadsheet; managers and coordinators can fix their own team's |

## Approaches considered

**How members are given access**

- **A. A separate list of team accounts, with members allowed in one check at a time (chosen).** Members are not
  written into `event_roles` at all. A new helper, "is on this team", is added only to the checks members should
  pass. Every check that is not touched keeps refusing them, and "not a team manager means staff" stays true
  everywhere without edits. More work: each allowed check is widened and tested.
- **B. A new `team_member` value in the role list.** Reads naturally, but it fails open: every one of the
  "anything but a team manager is staff" tests would treat students as staff until found and changed. Postgres also
  refuses to use a new role value in the same transaction that adds it, and the installer runs every migration
  together.
- **C. Members as team managers with a "limited" mark.** Quickest, but every one of those checks grants full
  access unless it is changed to look at the mark. One missed check gives a student full control.
- **D. No accounts; put the schedule and results on the pass page.** Does not give identity for feedback, and the
  user asked for accounts.

**How an account is tied to a person on the team list**

- **A. The account points at the student's pass (chosen).** The pass already follows a student when the manager
  corrects the list (removing and re-adding gives a new member id; the pass re-links by name or portrait). Pointing
  at the pass gets that behaviour for free.
- **B. The account points at the member id.** The link breaks every time a typo is fixed, and the re-linking rules
  would have to be written a second time.
- **C. Put the email address inside the team list.** The list is saved whole by the submission page and read by
  several public-facing functions. An address stored there is one mistake away from being shown.

## Design

### The three kinds of account

| Kind | Stored as | Powers |
| --- | --- | --- |
| Member | A row in the new `team_accounts` table | The five things above, read-only except feedback |
| Team manager | A `team_accounts` row **and** the existing `team_manager` role for that team | Full |
| Coordinator | The existing `team_manager` role for each of her teams, marked `coordinator` | Full, across her teams |

Full access stays exactly what it is today: holding `team_manager` for the team. The checks that grant it are not
touched. An existing team manager with no `team_accounts` row carries on unchanged, with the pass they have now.

### Data

Migration `0062_team_accounts.sql` (the next free number when the work starts).

- **`team_accounts`**: id, event, team, email (lower case, trimmed, checked for shape), name, user id (empty until
  that address first signs in), pass id (the student pass this person holds; empty until matched), created by,
  created at. One row per student per team. Unique on event, team and email. At most 12 per team, as on the team
  list. Row-level security on, no grants: every read and write goes through functions, like the pass tables.
- **`event_roles` and `invitations`** gain `coordinator boolean not null default false`, allowed only on
  `team_manager` rows.
- **`passes`** gains a third kind, `coordinator`: one per account per event, not tied to a single team.
- **`on_team(event, team)`**: true when the caller manages the team or has a signed-in `team_accounts` row for it
  and the event is active. This is the only way a member is recognised.
- **`is_member(event)`** also answers yes for a signed-in team account, so the event appears in their list. Each of
  its nine live uses (seven functions, and the `events_select` and `races_read` policies) is checked as part of this
  work and gets a test.
- **`effective_event_roles`** is recreated in the same migration. It unions `r.*` with a fixed list of columns, so
  adding a column to `event_roles` without recreating it breaks `myRoles` for everyone, and the migration is
  installed before the app.
- **`claim_event_invitations`** carries the `coordinator` mark from the invitation to the role. `set_team_contact`
  keeps creating unmarked manager invitations.

### What a member is let into

Each line is a check that changes from "manages this team" to "is on this team". Everything not listed stays as it
is and refuses members.

| Area | Member can | Today's check |
| --- | --- | --- |
| The event and their own team | See them | `events` and `teams` read policies |
| Schedule | Read their team's published schedule | `my_schedule` |
| Results, once released | Read what the team manager reads: standings row, scorecards and judges' feedback, penalties, inspection, race results | `released_results`; the "released and manages the team" policies in 0002, 0003, 0010, 0012, 0037 |
| Submissions | See status, deadlines, late penalties, the files, the team's details and photos | `submission_state` (both its `manages_team` test and its direct role test); reading team files, media details and photos |
| Feedback | Send a concern for their team, and read the team's concerns and the organisers' answers | `submit_team_concern`, `list_team_concerns` |
| ID card | Open their own (next section) | new |

Members are refused, by the database and not only by the menu: uploading or deleting files and photos, saving team
details, sending a submission receipt, team branding, the Paddock Passes page and everything on it, the team's
contact address, the pass check reference, and every staff page.

Feedback now has several possible senders per team, so each concern shows the sender's name to the team and to the
organisers. Only people on the team can send one, so this never names a hidden account.

### In the app

- `myRoles` returns a member as a role named `team_member` for their team, made up on the client the way
  `spectator` already is. It is never stored and cannot be invited from the People page.
- The seven "not a team manager" tests in the app (`scores`, `racing`, `event-home`, `event-nav`,
  `pass-reference`, `team-garage`, `events`) move to one shared helper that names staff roles outright, so a new
  role can never again count as staff by omission.
- **A member's event menu:** My ID card, My Schedule, Submissions, Team feedback, and after release the same
  Results, Scores and Race control pages a team manager gets.
- **Submissions for a member** is the same page with every upload, replace, delete and receipt control absent, and
  a line saying the team manager or coordinator submits for the team.
- **Coordinators and the team picker.** Every team page shows a team picker when the account has more than one
  team, and the choice carries from page to page within an event. Most team pages already cope with several teams;
  each is checked with a two-team account.
- A coordinator is labelled "Coordinator" wherever the app shows a role name.

### ID cards

- **A member or team manager with an account** holds the student pass for their entry on the team list.
- **A team manager's old pass.** The separate manager pass is replaced at the moment their account is matched to
  their entry on the team list, not before. Its recorded door checks move to the student pass, so Arrivals still
  shows them. If the old pass was on a phone, that card stops and My ID card asks them to add the new one. A team
  manager who is never matched (not on the team list, or not in a sheet) keeps the manager pass for good.
  `pass_sync`, `pass_holder` and `pass_holders` change to follow these rules.
- **Matching an account to a pass.** When accounts are imported, when the team list is saved, and when the account
  first signs in: if exactly one student pass on the team has the same name (ignoring case and spacing) and nobody
  else holds it, the account is tied to it. Otherwise it stays unmatched, and the team manager, the coordinator or
  an organiser picks the person on the Paddock Passes page.
- **Keeping the match through a correction.** The submission page corrects a member with two saves: remove, then
  add. Today a pass that is not on a phone and has no link out is deleted on the first save. A pass held by an
  account is now kept for the same seven days as one on a phone, so the second save finds it. If the pass does go,
  the account becomes unmatched and is matched again by name.
- **My ID card**, a new page for everyone on a team. It shows the front of the card, and one button: **Add to this
  phone**. That makes a single-use link for the caller's own pass and opens the existing pass page (`/pass/`), so
  the card then works with no signal, exactly like a pass sent by the manager. If the card is already on a phone the
  page says since when, and warns that adding it here takes it off the other one.
  - Not matched yet: "Your ID card is not ready. Ask your team manager to match your account to your name on the
    team list."
  - No team list yet: "Your team has not submitted its member list yet."
- **Sending from the manager still works**, for a student with no account or no phone. A pass lives on one student
  phone at a time whichever way it arrived; the latest wins.
- **The Paddock Passes page** shows, under each student, the account tied to them (address, signed in or not) with
  controls to add, correct, match or remove it.
- **The coordinator's card.** One pass per event. Her name, typed once, and an optional portrait from her camera,
  as team managers have today. Role "Coordinator". The per-team manager passes she had are replaced when the mark
  is set, and their door checks move across.
  - **With one team** the card is the ordinary card for that team (foil number, team name, school, stream band),
    with the role reading "Coordinator".
  - **With several teams** the school sits where the team name is (the first team's, with "and others" if they
    differ). The foil number slot holds her team numbers at a smaller size, up to four, then "+2". The stream band
    is neutral and reads "Coordinator", since her teams may sit in different streams.
  - The back lists the next activities of all her teams, each marked with its team number.
  - Door check shows her as "Coordinator" with her team numbers, and Arrivals lists coordinators in their own group.
- A coordinator or team manager who loses the team loses the card, as now. A removed account loses its hold on the
  pass at once.

This replaces one line of the Paddock Pass design, which listed student accounts as a non-goal. That document gets
a pointer to this one.

### Getting the addresses in

**Organisers and the Chair: People page, new "Team accounts" section.**

- Upload a CSV with four columns: `Team number`, `Name`, `Email`, `Role`. Role is `Member`, `Team manager` or
  `Coordinator`. A coordinator has one row per team. A blank role means Member for a new address and "leave as it
  is" for an address the team already has.
- The page shows a preview before anything is saved: how many accounts will be added, changed and left alone, and
  every problem by row (unknown team number, an address that is not an address, the same address twice on a team,
  one student address on two teams, more than 12 students on a team, an address that already holds a staff role at
  the event). Nothing is saved while there are errors.
- Uploading again is safe. The same team and address updates the name and role. A file never removes accounts that
  are missing from it.
- Only a row that says `Member` outright takes full access away from a current team manager or coordinator, and
  the preview names each person it would affect before anything is saved.
- The same section lists accounts by team with their status (not signed in, signed in, ID card matched or not) and
  lets an organiser add, correct or remove one by hand.

**Team managers and coordinators: their own team, on the Paddock Passes page.**

- Add a member's account, correct a name or address, match it to a person on the list, remove it.
- They cannot make anyone a team manager or coordinator, and cannot change a team manager's or coordinator's
  account. Only organisers and the Chair hand out full access.
- Correcting an address that has already signed in signs the old address out of the team: the row goes back to "not
  signed in" and waits for the new address.

### Signing in

- A student opens the platform, types their registered address and gets the usual sign-in email. On that first
  verified sign-in, `claim_event_invitations` also fills in the user on every `team_accounts` row waiting for that
  address.
- Team manager and coordinator rows create the usual `team_manager` invitation, claimed the same way.

### Emails

The import sends no email. An invitation and a sign-in email are the same send (`send-invitation` calls
`signInWithOtp`, as the login screen does), through one sender with one limit, and the Supabase project also hosts
another application. A regional has about 300 students, each of whom needs one sign-in email per device. Sending
300 invitations as well would double that for no gain. Organisers tell coordinators, through their usual channel,
that students sign in with their registered address. Team manager and coordinator invitations appear in the People
list as "not emailed", with the existing button to send one.

Because every student needs one sign-in email, the limit matters on the day:

- Before the first regional, the live limit on sign-in emails per hour is checked and raised if 300 in a morning
  would not fit.
- Students are asked to sign in and add their ID card in the week before, not at the door.
- A pass sent by the team manager needs no sign-in and stays as the fallback at the door.

### Privacy and security

- A member's email address can be read by: organisers and the Chair of that event, the team manager and coordinator
  of that team, and the member themself. Not by other members, other teams, judges, or platform spectators.
- A team manager's or coordinator's address is handled as a team manager's is today: it sits in `event_roles` and
  `invitations`, where event staff and platform spectators can read it and the audit log records it. Team managers
  are already students, so this is not a new exposure, and it is left as it is.
- No function returns who created or changed an account.
- The audit log records changes to `team_accounts` by account id and team, without copying the address into the
  detail.
- Removing an account ends its access on the next request. Everything is removed with the team or the event.
- Tests and fixtures use made-up addresses on `example.org`. No real address goes into the repository.
- Members are refused by the database for everything outside the table above, so a hand-typed address or a direct
  call gets nowhere.

### Testing

- **SQL (pglite).**
  - For each line of the access table: a member of team 1 reads team 1 and is refused team 2.
  - For each manager-only function (uploads, photos, team details, receipts, branding, every pass function, team
    contact): a member is refused.
  - A sweep: signed in as a member, read every table granted to signed-in users and find only rows for their own
    team or rows that are public after release.
  - `sees_all_teams` is false for a member; the pass check reference refuses them.
  - Claiming on first sign-in; an unverified address claims nothing; a removed account is refused at once; a
    corrected address moves access to the new address.
  - Import: each kind of bad row; a second upload changes nothing; a Team manager row grants full access; a
    blank role leaves a current manager alone; the word Member removes it; a coordinator across two teams.
  - `myRoles` still works for every existing role after the migration, before any new app code.
  - Passes: matching by name, the ambiguous case left unmatched, a hand match, the match surviving a corrected
    team list (remove and add as two saves, with the pass not on a phone), a team manager's door checks surviving
    the swap, a linked team manager having one pass, a coordinator having one pass for two teams, a member making
    a link for their own pass only.
  - No function output a member can call contains another person's email address.
- **UI (jsdom).** A member's menu and home tiles; Submissions with no upload controls; My ID card in each state; the
  import preview with good and bad rows; the team picker for a two-team coordinator; the staff helper with every
  role.
- **On the live Test Event.** Import a sheet for two test teams, then run each access check as the new accounts
  using the run-as-user method. The user tries a real sign-in with addresses they control.

### Build order

Each step ends with something that works on its own.

1. **Accounts and access.** `team_accounts`, `on_team`, the widened checks, claiming on sign-in, the member's menu
   and read-only pages, the import and the People section.
2. **ID cards for accounts.** Matching, My ID card, the account controls on the Paddock Passes page, one pass for a
   linked team manager.
3. **Coordinators.** The `coordinator` mark, her single card, the team picker carried across pages, Door check and
   Arrivals.

### Rollout

1. Build on `feature/team-member-accounts`, cut from up-to-date main so the installer keeps every grant.
2. Install the migration on the live database before any app code is pushed.
3. Show it on the Test Event.
4. Ask before merging to `main`, since that deploys production.

## Calls made by the builder, open to correction

- Members can open and download their team's submitted files, not just see that they were submitted.
- After results are released a member sees exactly what the team manager sees, including judges' feedback.
- Everyone on a team sees all of the team's feedback to the event, with the sender's name on each.
- Team managers and coordinators can add and remove member accounts for their own team, not only correct them.
- Only organisers and the Chair can make someone a team manager or coordinator.
- The import sends no emails.
- An upload never removes accounts; removal is always a deliberate click.
- A student address may be on only one team per event.
- Platform spectators do not see student email addresses.
- An account is matched to its ID card by name automatically, and by hand when the names differ.
- A member's ID card lives on the pass page after "Add to this phone"; the signed-in page shows only the front.
- The coordinator's card: with one team it is that team's ordinary card; with several it shows her team numbers
  small in the foil slot and a neutral band reading "Coordinator".
- A team manager's old pass is swapped for their student pass when their account is matched, and they add the card
  to their phone again once.
- A blank role in the sheet never takes access away; only the word `Member` does.
- Team managers' and coordinators' addresses stay visible to event staff and platform spectators, as they are today.
  Only members' addresses get the tighter rule.
- Students sign in before the event, and the sign-in email limit is checked before the first regional.
- Existing team managers who are not in an uploaded sheet keep their access and their current pass.
- The feature is on for every event, so the Test Event can be used to try it.

## Left to the builder

- The exact SQL shape of each widened check, and whether members get their own functions or share the manager's.
- How the team picker remembers its choice.
- How the coordinator pass fits the pass tables (a team-less row, or one row with a list of teams).
- The layout of the Team accounts section and of the account controls on the Paddock Passes page.
- Whether the work lands as one migration or one per build step.
