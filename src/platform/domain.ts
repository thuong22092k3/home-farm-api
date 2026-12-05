export type Role =
  'CUSTOMER' | 'FARMER' | 'ADMIN' | 'SUPER_ADMIN' | 'QA' | 'LOGISTICS';

export type AdminPermission =
  | 'DASHBOARD_READ'
  | 'USERS_READ'
  | 'USERS_WRITE'
  | 'PARTNERS_READ'
  | 'PARTNERS_WRITE'
  | 'APPROVALS_MANAGE'
  | 'ORDERS_READ'
  | 'ORDERS_WRITE'
  | 'PLANS_MANAGE'
  | 'COMPLIANCE_MANAGE'
  | 'FINANCE_MANAGE'
  | 'REVENUE_MANAGE'
  | 'SUPPORT_MANAGE'
  | 'ANALYTICS_READ'
  | 'SETTINGS_MANAGE'
  | 'AUDIT_READ'
  | 'ADMINS_MANAGE';

export const ADMIN_PERMISSIONS: AdminPermission[] = [
  'DASHBOARD_READ',
  'USERS_READ',
  'USERS_WRITE',
  'PARTNERS_READ',
  'PARTNERS_WRITE',
  'APPROVALS_MANAGE',
  'ORDERS_READ',
  'ORDERS_WRITE',
  'PLANS_MANAGE',
  'COMPLIANCE_MANAGE',
  'FINANCE_MANAGE',
  'REVENUE_MANAGE',
  'SUPPORT_MANAGE',
  'ANALYTICS_READ',
  'SETTINGS_MANAGE',
  'AUDIT_READ',
];

export type Entity = Record<string, unknown> & {
  id: string;
  createdAt: string;
  updatedAt: string;
};

export function orderInventoryPlotIds(order: Entity): string[] {
  return order.adoptionKind === 'TREE_GROUP' && Array.isArray(order.adoptedTreeIds)
    ? order.adoptedTreeIds
    : [String(order.plotId)];
}

export function orderJournalPlotId(order: Entity) {
  return String(order.adoptionKind === 'TREE_GROUP' ? order.adoptionLotId : order.plotId);
}

export const now = () => new Date().toISOString();

export const publicUser = (user: Entity) => {
  const { password: _password, ...safe } = user;
  return safe;
};
