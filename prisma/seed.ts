import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { PERMISSIONS, ROLE_DEFINITIONS } from '../src/common/permissions';
const prisma = new PrismaClient();

async function main() {
  for (const key of PERMISSIONS) await prisma.permission.upsert({ where: { key }, update: {}, create: { key } });
  for (const [name, perms] of Object.entries(ROLE_DEFINITIONS)) {
    const role = await prisma.role.upsert({ where: { name }, update: {}, create: { name, description: name.replace('_', ' ') } });
    const existing = await prisma.rolePermission.count({ where: { roleId: role.id } });
    if (existing === 0 || name === 'SUPER_ADMIN') {
      const rows = await prisma.permission.findMany({ where: { key: { in: perms as string[] } } });
      await prisma.rolePermission.deleteMany({ where: { roleId: role.id } });
      await prisma.rolePermission.createMany({ data: rows.map((p) => ({ roleId: role.id, permissionId: p.id })) });
    }
  }

  const email = (process.env.SEED_SUPER_ADMIN_EMAIL || 'admin@whitehouse.local').toLowerCase();
  const admin = await prisma.user.upsert({
    where: { email }, update: {},
    create: { fullName: 'Super Admin', email, phone: '+2340000000000', type: 'STAFF', passwordHash: await bcrypt.hash(process.env.SEED_SUPER_ADMIN_PASSWORD || 'ChangeMe123!', 12) },
  });
  const sa = await prisma.role.findUniqueOrThrow({ where: { name: 'SUPER_ADMIN' } });
  await prisma.userRole.upsert({ where: { userId_roleId: { userId: admin.id, roleId: sa.id } }, update: {}, create: { userId: admin.id, roleId: sa.id } });

  if (!(await prisma.restaurant.findFirst())) {
    await prisma.restaurant.create({
      data: {
        name: 'White House', description: 'Delicious food, made for you.', phone: '', email: '', address: '',
        settings: { create: { status: 'OPEN', deliveryFee: 500, minimumOrderValue: 1000 } },
      },
    });
  }

  // Sample menu. EDIT THESE from the admin dashboard; replace images with the real White House photos.
  const cats = ['Rice', 'Chicken', 'Snacks', 'Drinks', 'Local Dishes', 'Fast Food', 'Special Meals'];
  for (const [i, name] of cats.entries()) await prisma.category.upsert({ where: { name }, update: {}, create: { name, sortOrder: i } });
  if ((await prisma.product.count()) === 0) {
    const c = Object.fromEntries((await prisma.category.findMany()).map((x) => [x.name, x.id]));
    const items = [
      { name: 'Jollof Rice & Chicken', description: 'Smoky party jollof rice served with grilled chicken.', price: 3500, categoryId: c['Rice'], isPopular: true, isSpecial: true,
        variations: [{ name: 'Regular', priceDelta: 0 }, { name: 'Large', priceDelta: 1000 }], extras: [{ name: 'Extra chicken', price: 1500 }, { name: 'Fried plantain', price: 500 }] },
      { name: 'Fried Rice Special', description: 'Vegetable fried rice with turkey and coleslaw.', price: 3800, categoryId: c['Rice'], isPopular: true, variations: [], extras: [{ name: 'Extra sauce', price: 300 }] },
      { name: 'Peppered Chicken', description: 'Crispy chicken tossed in spicy pepper sauce.', price: 3000, categoryId: c['Chicken'], isFeatured: true, variations: [], extras: [] },
      { name: 'Pounded Yam & Egusi', description: 'Soft pounded yam with rich egusi soup and assorted meat.', price: 4500, categoryId: c['Local Dishes'], isFeatured: true, variations: [], extras: [{ name: 'Extra meat', price: 800 }] },
      { name: 'Meat Pie', description: 'Flaky pastry filled with seasoned minced meat.', price: 800, categoryId: c['Snacks'], variations: [], extras: [] },
      { name: 'Chapman', description: 'Chilled classic Nigerian cocktail (non-alcoholic).', price: 1500, categoryId: c['Drinks'], variations: [], extras: [] },
    ];
    for (const { variations, extras, ...p } of items) await prisma.product.create({ data: { ...p, variations: { create: variations }, extras: { create: extras } } });
  }
  if ((await prisma.faq.count()) === 0) await prisma.faq.create({ data: { question: 'How do I pay for my order?', answer: 'The restaurant will confirm any payment arrangement with you directly after you place your order.' } });
  console.log(`Seed complete. Super Admin: ${email}`);
}
main().finally(() => prisma.$disconnect());
