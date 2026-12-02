// Permission matrix (spec E1). The UI uses it to hide controls; the API enforces it.
// Hiding a control is never authorization (contract §2).

export const ROLES = Object.freeze(["learner", "coach", "tenant_admin", "platform_admin"]);

export const PERMISSIONS = Object.freeze({
  "learner.self": ["learner", "coach", "tenant_admin"],
  "coach.cohorts.read": ["coach", "tenant_admin"],
  "coach.reports.export": ["coach", "tenant_admin"],
  "admin.console": ["tenant_admin", "platform_admin"],
  "admin.tenants.read": ["tenant_admin", "platform_admin"],
  "admin.tenants.status": ["platform_admin"],
  "admin.packs.read": ["tenant_admin", "platform_admin"],
  "admin.packs.toggle": ["tenant_admin", "platform_admin"],
  "admin.packs.lifecycle": ["platform_admin"],
  "admin.usage.read": ["tenant_admin", "platform_admin"],
  "admin.audit.read": ["tenant_admin", "platform_admin"],
  "admin.people.manage": ["tenant_admin", "platform_admin"],
  "admin.enquiries.read": ["platform_admin"],
});

/** Scope notes rendered in docs/PERMISSIONS.md and enforced in the mock API. */
export const SCOPE_RULES = Object.freeze({
  "coach.cohorts.read": "coach: assigned cohorts only; tenant_admin: all cohorts in own tenant",
  "admin.tenants.read": "tenant_admin: own tenant only; platform_admin: all tenants (audited)",
  "admin.usage.read": "tenant_admin: own tenant aggregates only; platform_admin: all (audited)",
  "admin.audit.read": "tenant_admin: own tenant events; platform_admin: all",
  "admin.people.manage": "tenant_admin: invite people and manage cohorts in own organisation; platform_admin: in the organisation they act in",
});

export function can(role, permission) {
  return Boolean(PERMISSIONS[permission]?.includes(role));
}
