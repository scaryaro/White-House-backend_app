export const PERMISSIONS = [
  'products.manage', 'categories.manage', 'orders.view', 'orders.manage',
  'customers.view', 'customers.manage', 'deliveries.manage', 'deliveries.assigned',
  'support.chat', 'support.calls', 'notifications.send', 'promotions.manage',
  'staff.manage', 'settings.manage', 'reports.view', 'logs.view',
] as const;
export type PermissionKey = (typeof PERMISSIONS)[number];

export const ROLE_DEFINITIONS: Record<string, PermissionKey[]> = {
  SUPER_ADMIN: [...PERMISSIONS],
  RESTAURANT_ADMIN: [
    'products.manage', 'categories.manage', 'orders.view', 'orders.manage', 'customers.view',
    'customers.manage', 'deliveries.manage', 'support.chat', 'support.calls',
    'notifications.send', 'promotions.manage', 'settings.manage', 'reports.view',
  ],
  MANAGER: ['products.manage', 'categories.manage', 'orders.view', 'orders.manage', 'customers.view', 'deliveries.manage', 'reports.view'],
  SUPPORT_STAFF: ['support.chat', 'support.calls', 'customers.view', 'orders.view'],
  DELIVERY_STAFF: ['deliveries.assigned'],
};
