import type { Role, RoleRow } from '../api';

/** The roles that make someone event staff. A team manager and a team member are the team side, never staff. */
export const STAFF_ROLES: readonly Role[] = ['organiser', 'chair', 'lead_judge', 'judge', 'scrutineer', 'race_official', 'spectator'];
/** Holds any staff role (a spectator counts: they read what staff read). */
export const isStaff = (roles: RoleRow[]): boolean => roles.some((r) => STAFF_ROLES.includes(r.role));
/** Has roles and all of them are on the team side. */
export const teamOnly = (roles: RoleRow[]): boolean => roles.length > 0 && !isStaff(roles);
/** Teams the person manages. */
export const fullTeamIds = (roles: RoleRow[]): string[] => teamIdsOf(roles, ['team_manager']);
/** Teams the person manages or is a student on. */
export const teamIds = (roles: RoleRow[]): string[] => teamIdsOf(roles, ['team_manager', 'team_member']);
/** On the team side, and a manager of none of it. */
export const memberOnly = (roles: RoleRow[]): boolean => teamOnly(roles) && fullTeamIds(roles).length === 0;

function teamIdsOf(roles: RoleRow[], kinds: Role[]): string[] {
  return [...new Set(roles.filter((r) => kinds.includes(r.role) && r.teamId).map((r) => r.teamId as string))];
}
