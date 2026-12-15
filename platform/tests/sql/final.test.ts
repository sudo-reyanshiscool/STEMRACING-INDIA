import { beforeAll, describe, expect, it } from 'vitest';
import { as, denied, ids, makeDb, seedWorld, type Who, type World } from './harness';

let w: World;
beforeAll(async () => {
  w = await seedWorld(await makeDb());
});

const makeCard = (who: Who, team: string, area: string) =>
  as(w.db, who, async (q) => (await q('insert into scorecards(event_id, team_id, area_id) values ($1, $2, $3) returning id', [w.eventId, team, area])).rows[0].id as string);
const fill = async (who: Who, card: string) => {
  for (const [c, v] of [['engagement-presentation-dynamics', 14], ['team-contribution', 12]] as const) {
    await as(w.db, who, (q) => q('insert into scorecard_scores(scorecard_id, criterion_id, score) values ($1, $2, $3)', [card, c, v]));
  }
};
const submit = (who: Who, card: string) => as(w.db, who, (q) => q(`update scorecards set status = 'submitted' where id = $1`, [card]));
const declare = (who: Who, team: string) => as(w.db, who, (q) => q('insert into judge_conflicts(event_id, team_id) values ($1, $2)', [w.eventId, team]));
const setReleasedRaw = (v: boolean) => w.db.query('update events set results_released = $2 where id = $1', [w.eventId, v]);

describe('I2: a conflict cannot be declared after the judge submitted for that team', () => {
  it('refuses with a locked error once a card for the team is submitted, and still allows other teams', async () => {
    const card = await makeCard('judgeV', w.team1, 'verbal-technique');
    await fill('judgeV', card);
    await declare('judgeV', w.team1); // a draft card does not stop it (the policies then block further scoring)
    await as(w.db, 'chair', (q) => q('delete from judge_conflicts where event_id = $1 and team_id = $2', [w.eventId, w.team1]));
    await submit('judgeV', card);
    await expect(declare('judgeV', w.team1)).rejects.toMatchObject({ code: '55000' });
    await expect(declare('judgeV', w.team1)).rejects.toThrow(/submitted/);
    await declare('judgeV', w.team2);
  });

  it('keeps other judges and the impersonation attempt on the ordinary access rules', async () => {
    // judgeD has not submitted for team1, so the rule does not apply to them.
    await declare('judgeD', w.team1);
    // Naming someone else as the judge is still plain permission denied, never the locked error.
    await denied(as(w.db, 'judgeD', (q) => q('insert into judge_conflicts(event_id, team_id, judge_id) values ($1, $2, $3)', [w.eventId, w.team1, ids.judgeV])));
    await expect(as(w.db, 'judgeD', (q) => q('insert into judge_conflicts(event_id, team_id, judge_id) values ($1, $2, $3)', [w.eventId, w.team1, ids.judgeV])))
      .rejects.not.toMatchObject({ code: '55000' });
  });

  it('refuses declaring while results are released', async () => {
    await setReleasedRaw(true);
    try {
      await expect(declare('leadV', w.team2)).rejects.toMatchObject({ code: '55000' });
    } finally {
      await setReleasedRaw(false);
    }
  });

  it('lets the Chair and Organiser read every declared conflict, and a judge only their own', async () => {
    const seen = (who: Who) => as(w.db, who, async (q) => (await q('select judge_id from judge_conflicts where event_id = $1', [w.eventId])).rows.map((r: { judge_id: string }) => r.judge_id).sort());
    expect((await seen('chair')).length).toBeGreaterThanOrEqual(2);
    expect(await seen('organiser')).toEqual(await seen('chair'));
    expect(await seen('judgeD')).toEqual([ids.judgeD]);
    expect(await seen('mgr1')).toEqual([]);
  });
});

describe('I3: removing an override', () => {
  const put = () => as(w.db, 'chair', (q) => q(`insert into score_overrides(event_id, team_id, area_id, value, reason) values ($1, $2, 'pit-display', 30, 'Cross-moderated') on conflict (event_id, team_id, area_id) do update set value = 30`, [w.eventId, w.team1]));
  const count = async () => (await w.db.query<{ n: number }>('select count(*)::int as n from score_overrides where team_id = $1', [w.team1])).rows[0].n;

  it('lets only the Chair delete one, audits it, and freezes it while released', async () => {
    await put();
    for (const who of ['judgeV', 'leadV', 'mgr1', 'outsider', null] as const) {
      await denied(as(w.db, who, (q) => q('delete from score_overrides where team_id = $1', [w.team1])));
    }
    expect(await count()).toBe(1);
    await setReleasedRaw(true);
    try {
      await expect(as(w.db, 'chair', (q) => q('delete from score_overrides where team_id = $1', [w.team1]))).rejects.toThrow(/released/);
    } finally {
      await setReleasedRaw(false);
    }
    await as(w.db, 'chair', (q) => q('delete from score_overrides where team_id = $1', [w.team1]));
    expect(await count()).toBe(0);
    const audit = await w.db.query<{ action: string; actor: string }>(`select action from audit_log where entity = 'score_overrides' and action = 'delete'`);
    expect(audit.rows.length).toBeGreaterThanOrEqual(1);
  });
});

describe('I4: releasing is checked on the server', () => {
  const HASH = 'c'.repeat(64);
  /** The inputs the client would publish: what is counted right now. */
  const currentInputs = async () => {
    const q = (sql: string) => w.db.query(sql, [w.eventId]).then((r) => r.rows);
    return {
      teams: await q('select id from teams where event_id = $1'),
      cards: await q(`select team_id, area_id, judge_id from scorecards where event_id = $1 and status = 'submitted'`),
      overrides: await q('select team_id, area_id, value from score_overrides where event_id = $1'),
      penalties: await q('select team_id, points from penalties where event_id = $1'),
    };
  };
  const publish = async (released = true) => {
    const inputs = await currentInputs();
    return as(w.db, 'chair', (q) => q('insert into ranking_snapshots(event_id, ruleset_id, input_hash, inputs, rows, released) values ($1, $2, $3, $4::jsonb, $5::jsonb, $6) returning id',
      [w.eventId, 'india-national-finals-2026', HASH, JSON.stringify(inputs), '[]', released]));
  };
  const release = (who: Who | null) => as(w.db, who, (q) => q('select release_results($1)', [w.eventId]));
  const withdraw = (who: Who | null) => as(w.db, who, (q) => q('select withdraw_results($1)', [w.eventId]));
  const released = async () => (await w.db.query<{ r: boolean }>('select results_released as r from events where id = $1', [w.eventId])).rows[0].r;
  const reset = () => setReleasedRaw(false);

  it('denies setting results_released directly, for the Chair and Organiser too, but not renaming', async () => {
    for (const who of ['chair', 'organiser', 'judgeV', 'mgr1'] as const) {
      await expect(as(w.db, who, (q) => q('update events set results_released = true where id = $1', [w.eventId])), who).rejects.toThrow(/permission denied/);
    }
    await expect(as(w.db, 'chair', (q) => q('update events set results_released = false where id = $1', [w.eventId]))).rejects.toThrow(/permission denied/);
    await as(w.db, 'chair', (q) => q(`update events set name = 'Renamed event' where id = $1`, [w.eventId]));
    expect(await released()).toBe(false);
  });

  it('refuses to release without a published ranking', async () => {
    await expect(release('chair')).rejects.toMatchObject({ code: '55000' });
    await expect(release('chair')).rejects.toThrow(/publish/i);
    expect(await released()).toBe(false);
  });

  it('releases when the latest snapshot matches the current inputs, audits it, and withdraws on request', async () => {
    const card = await makeCard('judgeD', w.team2, 'de-portfolio');
    for (const c of ['design-concepts', '3d-modelling', 'computer-aided-analysis', 'cam-cnc', 'manufacturing-assembly', 'research-development', 'testing', 'design-process-evaluation', 'document-presentation']) {
      await as(w.db, 'judgeD', (q) => q('insert into scorecard_scores(scorecard_id, criterion_id, score) values ($1, $2, 15)', [card, c]));
    }
    await submit('judgeD', card);
    await publish();
    await release('chair');
    expect(await released()).toBe(true);
    const audit = await w.db.query<{ action: string; actor: string }>(`select action, actor from audit_log where entity = 'events' and entity_id = $1 order by id desc limit 1`, [w.eventId]);
    expect(audit.rows[0].actor).toBe(ids.chair);
    await release('chair'); // idempotent
    expect(await withdraw('chair')).toBeDefined();
    expect(await released()).toBe(false);
  });

  it('refuses non-Chairs and anonymous callers, for both functions', async () => {
    await publish();
    for (const who of ['judgeV', 'leadV', 'mgr1', 'outsider'] as const) {
      await expect(release(who), who).rejects.toThrow(/permission|only the Chair/i);
    }
    await expect(release(null)).rejects.toThrow(/permission denied/);
    await expect(withdraw(null)).rejects.toThrow(/permission denied/);
    await setReleasedRaw(true);
    try {
      for (const who of ['judgeV', 'mgr1'] as const) await expect(withdraw(who), who).rejects.toThrow(/permission|only the Chair/i);
      expect(await released()).toBe(true);
    } finally {
      await reset();
    }
  });

  it('refuses a release when anything changed after the snapshot: a new override, a submitted card, a removed penalty, a reopened card', async () => {
    await publish();
    await as(w.db, 'chair', (q) => q(`insert into score_overrides(event_id, team_id, area_id, value, reason) values ($1, $2, 'pit-display', 20, 'Cross-moderated')`, [w.eventId, w.team2]));
    await expect(release('chair')).rejects.toMatchObject({ code: '55000' });
    await expect(release('chair')).rejects.toThrow(/out of date/);
    await publish();
    await release('chair');
    await reset();

    const pid = (await as(w.db, 'chair', (q) => q(`insert into penalties(event_id, team_id, points, reason) values ($1, $2, 5, 'Unsuccessful appeal') returning id`, [w.eventId, w.team2]))).rows[0].id;
    await publish();
    await as(w.db, 'chair', (q) => q('delete from penalties where id = $1', [pid]));
    await expect(release('chair')).rejects.toThrow(/out of date/); // a deletion leaves no later timestamp: the counts catch it
    await publish();

    const card = await makeCard('judgeV', w.team1, 'verbal-composition');
    for (const c of ['content-quality', 'time-clarity-structure']) {
      await as(w.db, 'judgeV', (q) => q('insert into scorecard_scores(scorecard_id, criterion_id, score) values ($1, $2, 10)', [card, c]));
    }
    await submit('judgeV', card);
    await expect(release('chair')).rejects.toThrow(/out of date/);
    await publish();
    await as(w.db, 'chair', (q) => q('select reopen_scorecard($1, $2)', [card, 'Judge asked to fix a typo']));
    await expect(release('chair')).rejects.toThrow(/out of date/);
    await publish();
    await release('chair');
    await reset();
  });

  it('exposes the two functions to authenticated only, pinned to a search_path, and has the guards take the event lock', async () => {
    const f = await w.db.query<{ proname: string; anon: boolean; auth: boolean; pub: boolean; def: boolean; cfg: string[] }>(
      `select p.proname, prosecdef as def, proconfig as cfg,
              has_function_privilege('anon', p.oid, 'execute') as anon, has_function_privilege('authenticated', p.oid, 'execute') as auth,
              exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0 and a.privilege_type = 'EXECUTE') as pub
       from pg_proc p where p.proname in ('release_results', 'withdraw_results') order by 1`);
    expect(f.rows.map((r) => r.proname)).toEqual(['release_results', 'withdraw_results']);
    for (const r of f.rows) {
      expect({ anon: r.anon, auth: r.auth, pub: r.pub, def: r.def }, r.proname).toEqual({ anon: false, auth: true, pub: false, def: true });
      expect(r.cfg).toContain('search_path=public, pg_temp');
    }
    const guards = await w.db.query<{ proname: string; src: string }>(
      `select proname, prosrc as src from pg_proc where proname in ('scorecards_fill', 'scorecards_guard', 'scorecards_delete_guard', 'scores_guard', 'scores_delete_guard', 'overrides_guard', 'penalties_guard')`);
    expect(guards.rows).toHaveLength(7);
    for (const g of guards.rows) expect(g.src, g.proname).toContain('event_released_locked');
    const helper = await w.db.query<{ src: string; vol: string }>(`select prosrc as src, provolatile as vol from pg_proc where proname = 'event_released_locked'`);
    expect(helper.rows[0].src).toMatch(/for share/i);
    expect(helper.rows[0].vol).toBe('v');
  });
});

describe('M2: a snapshot is always a released-capable record', () => {
  const insert = (released: boolean | null) => as(w.db, 'chair', (q) => q(
    released === null
      ? `insert into ranking_snapshots(event_id, ruleset_id, input_hash, inputs, rows) values ($1, 'india-national-finals-2026', $2, '{}', '[]') returning released`
      : `insert into ranking_snapshots(event_id, ruleset_id, input_hash, inputs, rows, released) values ($1, 'india-national-finals-2026', $2, '{}', '[]', ${released}) returning released`,
    [w.eventId, 'e'.repeat(64)]));

  it('rejects released = false and accepts the default and true', async () => {
    await expect(insert(false)).rejects.toMatchObject({ code: '23514' });
    await expect(insert(false)).rejects.toThrow(/released/);
    expect((await insert(null)).rows[0].released).toBe(true);
    expect((await insert(true)).rows[0].released).toBe(true);
    // not even a privileged session can slip one in around the API roles
    await expect(w.db.query(`insert into ranking_snapshots(event_id, ruleset_id, input_hash, inputs, rows, released) values ($1, 'india-national-finals-2026', $2, '{}', '[]', false)`, [w.eventId, 'e'.repeat(64)])).rejects.toThrow(/released/);
  });
});

describe('M3: anon cannot read who created an event or a snapshot', () => {
  const col = async (role: string, table: string, c: string) =>
    (await w.db.query<{ ok: boolean }>(`select has_column_privilege($1, $2, $3, 'select') as ok`, [role, table, c])).rows[0].ok;

  it('hides all snapshot columns from anon while keeping public event metadata', async () => {
    expect(await col('anon', 'events', 'created_by')).toBe(false);
    expect(await col('anon', 'ranking_snapshots', 'created_by')).toBe(false);
    expect(await col('anon', 'ranking_snapshots', 'inputs')).toBe(false);
    for (const c of ['id', 'name', 'starts_on', 'ruleset', 'results_released', 'created_at']) expect(await col('anon', 'events', c), `events.${c}`).toBe(true);
    for (const c of ['id', 'event_id', 'created_at', 'ruleset_id', 'input_hash', 'rows', 'released']) expect(await col('anon', 'ranking_snapshots', c), `snapshots.${c}`).toBe(false);
    // Since 0057 signed-in users cannot read who created an event either (the owner made the Test Event).
    expect(await col('authenticated', 'events', 'created_by')).toBe(false);
    expect(await col('authenticated', 'ranking_snapshots', 'created_by')).toBe(true);
  });

  it('refuses a select of created_by or * as anon, and serves the named columns', async () => {
    await setReleasedRaw(true);
    try {
      await expect(as(w.db, null, (q) => q('select created_by from events'))).rejects.toThrow(/permission denied/);
      await expect(as(w.db, null, (q) => q('select * from events'))).rejects.toThrow(/permission denied/);
      await expect(as(w.db, null, (q) => q('select created_by from ranking_snapshots'))).rejects.toThrow(/permission denied/);
      const rows = await as(w.db, null, async (q) => (await q('select id, name, starts_on, ruleset, results_released, created_at from events')).rows);
      expect(rows).toHaveLength(1);
      expect(rows[0].ruleset).toBeDefined();
      await expect(as(w.db, 'mgr1', (q) => q('select * from events where id = $1', [w.eventId]))).rejects.toThrow(/permission denied/);
      await as(w.db, 'mgr1', async (q) => (await q('select id, name from events where id = $1', [w.eventId])).rows);
    } finally {
      await setReleasedRaw(false);
    }
  });
});

describe('hardening across the whole schema after 0004', () => {
  it('pins search_path on every SECURITY DEFINER function and exposes only the intended functions to the API roles', async () => {
    const fns = await w.db.query<{ proname: string; def: boolean; cfg: string[] | null; anon: boolean; auth: boolean; pub: boolean }>(
      `select p.proname, p.prosecdef as def, p.proconfig as cfg,
              has_function_privilege('anon', p.oid, 'execute') as anon, has_function_privilege('authenticated', p.oid, 'execute') as auth,
              exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0 and a.privilege_type = 'EXECUTE') as pub
       from pg_proc p where p.pronamespace = 'public'::regnamespace order by 1`);
    for (const f of fns.rows) {
      if (f.def) expect(f.cfg, f.proname).toContain('search_path=public, pg_temp');
      expect(f.pub, `${f.proname} public`).toBe(false);
    }
    const anon = fns.rows.filter((f) => f.anon).map((f) => f.proname);
    expect(anon).toEqual(['claim_pass', 'event_active', 'event_branding', 'event_released', 'has_role', 'ingest_denford', 'is_chair_or_organiser', 'is_member', 'judges_panel', 'leads_panel', 'manages_team', 'on_team', 'pass_card', 'pass_now', 'public_standings', 'sees_all_teams', 'show_screen_picture', 'show_screen_state']);
    const auth = fns.rows.filter((f) => f.auth && !f.anon).map((f) => f.proname);
    expect(auth).toEqual([
      'acknowledge_result_email_retry', 'apply_judge_draw', 'apply_team_number_draw', 'approve_team_photo',
      'can_create_event', 'can_read_contact_audit', 'can_read_contact_broadcast', 'check_pass',
      'claim_invitations', 'complete_photo_processing', 'confirm_event_awards', 'create_branded_event',
      'create_event', 'create_named_events', 'delete_compulsory_asset', 'delete_event',
      'delete_team', 'delete_team_photo', 'door_list', 'door_portraits',
      'download_compulsory_asset', 'download_driver_portrait', 'download_team_brand_asset', 'download_team_file', 'download_team_photo',
      'draw_lots_state', 'effective_event_roles', 'get_broadcast_team_photo', 'get_compulsory_assets',
      'import_team_accounts', 'import_teams', 'inspection_scope', 'invite_organiser', 'invite_platform_member',
      'is_conflicted', 'is_platform_owner', 'judge_can_score', 'judges_panel_any',
      'leads_panel_any', 'list_deleted_events', 'list_event_drivers', 'list_event_invitations', 'list_event_penalties',
      'list_event_people', 'list_team_accounts', 'list_team_concerns', 'list_team_files', 'list_team_photo_history',
      'list_team_photos', 'my_pass', 'my_pass_link', 'my_schedule', 'my_team_memberships', 'organiser_identity_visible', 'owner_hide_mode',
      'pair_race_timing', 'pass_arrivals', 'pass_link', 'pass_pulse_key',
      'platform_access', 'platform_administrator', 'platform_manager', 'platform_spectator',
      'present_pass', 'publish_schedule', 'publish_show_screen', 'queue_bulk_photo_processing',
      'queue_photo_processing', 'queue_race_followup', 'queue_reaction_races', 'race_timing_state',
      'racing_state', 'record_pass_checks', 'record_submission_guide_progress', 'reject_team_photo',
      'release_results', 'released_results', 'remove_event_award', 'remove_organiser', 'remove_team_account',
      'rename_event', 'rename_event', 'reopen_inspection', 'reopen_scorecard',
      'reserve_invitation_email', 'reserve_submission_email', 'reserve_team_results_email', 'reset_pass',
      'resolve_team_concern', 'restore_event', 'restore_team_photo_version', 'result_mail_state',
      'save_card_review', 'save_event_award', 'save_inspection_scope', 'save_race',
      'save_racing_setup', 'save_schedule', 'save_submission_rules', 'save_team_account', 'save_team_media_details',
      'scheduling_state', 'set_event_dates', 'set_judge_assignment', 'set_judge_exemption', 'set_judge_name',
      'set_manager_pass_name', 'set_organiser_visibility', 'set_owner_hide_mode', 'set_pass_portrait', 'set_pass_portrait', 'set_team_account_pass',
      'set_team_contact', 'set_team_driver', 'show_screen_link', 'snapshot_inputs', 'specification_visible',
      'submission_guide_state', 'submission_state', 'submit_inspection', 'submit_team_concern',
      'team_branding_profile', 'team_driver', 'team_passes', 'team_results_packet', 'team_side', 'upload_compulsory_asset',
      'upload_corrected_team_photo', 'upload_team_file', 'upload_team_photo', 'withdraw_organiser_invitation',
      'withdraw_results',
    ]);
    for (const hidden of ['conflicts_guard', 'event_released_locked', 'protect_invitation_role', 'protect_organiser_removal', 'snapshots_guard']) {
      const f = fns.rows.find((x) => x.proname === hidden)!;
      expect([f.anon, f.auth, f.pub], hidden).toEqual([false, false, false]);
    }
  });
});
