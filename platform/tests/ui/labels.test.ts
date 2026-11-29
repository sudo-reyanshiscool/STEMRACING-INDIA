import { describe, expect, it } from 'vitest';
import type { Role } from '../../src/api';
import { ROLE_LABEL, roleLabel } from '../../src/ui/labels';

describe('the name of a role', () => {
  it('is Coordinator for a team manager with the coordinator mark', () => {
    expect(roleLabel({ role: 'team_manager', coordinator: true })).toBe('Coordinator');
  });
  it('is the usual name for every role without the mark', () => {
    for (const role of Object.keys(ROLE_LABEL) as Role[]) {
      expect(roleLabel({ role })).toBe(ROLE_LABEL[role]);
      expect(roleLabel({ role, coordinator: false })).toBe(ROLE_LABEL[role]);
    }
    expect(roleLabel({ role: 'team_manager' })).toBe('Team manager');
  });
});
