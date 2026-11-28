import { describe, expect, it } from 'vitest';
import type { Role, RoleRow } from '../../src/api';
import { STAFF_ROLES, fullTeamIds, isStaff, memberOnly, teamIds, teamOnly } from '../../src/ui/staff';

const row = (role: Role, teamId: string | null = null): RoleRow => ({ id: `${role}:${teamId}`, eventId: 'e', userId: 'u', role, panel: null, teamId, email: null });
const ALL: Role[] = ['organiser', 'chair', 'lead_judge', 'judge', 'scrutineer', 'race_official', 'team_manager', 'spectator', 'team_member'];

describe('one definition of staff', () => {
  it.each(ALL)('classifies a lone %s', (role) => {
    const staff = role !== 'team_manager' && role !== 'team_member';
    expect(isStaff([row(role)])).toBe(staff);
    expect(teamOnly([row(role)])).toBe(!staff);
    expect(STAFF_ROLES.includes(role)).toBe(staff);
  });
  it('treats nobody as neither staff nor a team', () => {
    expect(isStaff([])).toBe(false);
    expect(teamOnly([])).toBe(false);
    expect(memberOnly([])).toBe(false);
  });
  it('knows a lone member', () => {
    const roles = [row('team_member', 't1')];
    expect(teamOnly(roles)).toBe(true);
    expect(memberOnly(roles)).toBe(true);
    expect(teamIds(roles)).toEqual(['t1']);
    expect(fullTeamIds(roles)).toEqual([]);
  });
  it('is not member-only when the person also manages a team', () => {
    const roles = [row('team_manager', 't1'), row('team_member', 't2'), row('team_member', 't1')];
    expect(teamOnly(roles)).toBe(true);
    expect(memberOnly(roles)).toBe(false);
    expect(fullTeamIds(roles)).toEqual(['t1']);
    expect(teamIds(roles).sort()).toEqual(['t1', 't2']);
  });
  it('is never team-only once any staff role is held', () => {
    expect(teamOnly([row('team_member', 't1'), row('judge')])).toBe(false);
    expect(isStaff([row('team_member', 't1'), row('judge')])).toBe(true);
  });
});
