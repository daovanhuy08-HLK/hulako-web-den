// Xoá các SẢN PHẨM MẪU (cờ is_sample = true) trên website, kèm phiên bản và liên kết mua của chúng.
//   node tools/xoa-san-pham-mau.mjs            → CHỈ LIỆT KÊ (không xoá gì)
//   node tools/xoa-san-pham-mau.mjs --apply    → sao lưu ra JSON rồi mới xoá
//   thêm --local [--dir <thư mục>]             → CSDL thử trên máy (.local-db) thay vì website thật
// An toàn:
//   - DATABASE_URL lấy tạm từ Vercel vào thư mục tạm, đọc xong XOÁ NGAY, không in ra (giống tools/set-admin-password.mjs).
//   - Trước khi xoá: ghi toàn bộ dòng bị xoá + tham chiếu ra file sao lưu ngoài repo (99-Nhap-tam) để khôi phục được.
//   - Chỉ xoá sản phẩm có is_sample = true. Gỡ id đã xoá khỏi góc livestream, luật chọn đèn, bài viết, hỏi đáp (không xoá các mục đó).
//   - Chạy trong 1 transaction: lỗi giữa chừng thì không đổi gì.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const APPLY = process.argv.includes('--apply');
const LOCAL = process.argv.includes('--local');

function productionUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const dir = mkdtempSync(join(tmpdir(), 'hlk-env-'));
  const file = join(dir, 'prod.env');
  try {
    const r = spawnSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['vercel', 'env', 'pull', file, '--environment=production', '--yes'],
      { cwd: ROOT, stdio: ['ignore', 'ignore', 'pipe'], shell: process.platform === 'win32', encoding: 'utf8' });
    if (r.status !== 0 || !existsSync(file)) { console.error('✘ Không lấy được biến môi trường từ Vercel (npx vercel login?)'); process.exit(1); }
    const text = readFileSync(file, 'utf8');
    const pick = (k) => { const m = text.match(new RegExp(`^${k}="?([^"\\r\\n]*)"?`, 'm')); return m ? m[1].trim() : ''; };
    const url = pick('DATABASE_URL') || pick('POSTGRES_URL');
    if (!url) { console.error('✘ Vercel không trả DATABASE_URL.'); process.exit(1); }
    return url;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

async function openDb() {
  if (LOCAL) {
    const { PGlite } = await import('@electric-sql/pglite');
    const i = process.argv.indexOf('--dir');
    const db = new PGlite(i > 0 ? process.argv[i + 1] : join(ROOT, '.local-db'));
    return { tx: (fn) => db.transaction((t) => fn((q, p) => t.query(q, p).then((r) => r.rows))), query: (q, p) => db.query(q, p).then((r) => r.rows), close: () => db.close(), where: 'CSDL thử trên máy' };
  }
  const { default: postgres } = await import('postgres');
  const sql = postgres(productionUrl(), { prepare: false, max: 1 });
  return { tx: (fn) => sql.begin((t) => fn((q, p) => t.unsafe(q, p))), query: (q, p) => sql.unsafe(q, p), close: () => sql.end(), where: 'WEBSITE THẬT (Neon)' };
}

const db = await openDb();
try {
  const products = await db.query(`select p.*, c.name as category from products p left join categories c on c.id = p.category_id where p.is_sample = true order by p.created_at`);
  const all = await db.query('select count(*)::int as n, count(*) filter (where is_sample)::int as s from products');
  console.log(`${db.where}: ${all[0].n} sản phẩm, trong đó ${all[0].s} sản phẩm mẫu.`);
  if (!products.length) { console.log('Không có sản phẩm mẫu nào để xoá.'); process.exit(0); }
  const pids = products.map((p) => p.id);
  const variants = await db.query('select * from variants where product_id = any($1::uuid[])', [pids]);
  const vids = variants.map((v) => v.id);
  const links = vids.length ? await db.query('select * from channel_links where variant_id = any($1::uuid[])', [vids]) : [];
  for (const p of products) {
    const vs = variants.filter((v) => v.product_id === p.id);
    console.log(`  • ${p.name} — ${p.category ?? 'không danh mục'} · ${p.status} · ${vs.length} phiên bản · ${links.filter((l) => vs.some((v) => v.id === l.variant_id)).length} liên kết mua`);
  }
  const ref = {
    setups: await db.query(`select id, title from setups where variant_ids ?| $1::text[]`, [vids]),
    rules: await db.query(`select id from recommendation_rules where variant_ids ?| $1::text[]`, [vids]),
    revisions: await db.query(`select id from revisions where related_product_ids ?| $1::text[]`, [pids]),
    faqs: await db.query(`select id from faqs where product_id = any($1::uuid[])`, [pids]),
  };
  console.log(`Tham chiếu sẽ được gỡ (mục đó GIỮ NGUYÊN): ${ref.setups.length} góc livestream, ${ref.rules.length} luật chọn đèn, ${ref.revisions.length} phiên bản bài viết, ${ref.faqs.length} hỏi đáp.`);

  if (!APPLY) { console.log('\n(Chỉ liệt kê — chưa xoá gì. Chạy kèm --apply để xoá.)'); process.exit(0); }

  // Sao lưu trước khi xoá
  const dir = join(ROOT, '..', '99-Nhap-tam', 'backup-san-pham-mau');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `san-pham-mau-${LOCAL ? 'local' : 'production'}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  const full = {
    setups: await db.query('select id, variant_ids from setups where id = any($1::uuid[])', [ref.setups.map((x) => x.id)]),
    rules: await db.query('select id, variant_ids from recommendation_rules where id = any($1::uuid[])', [ref.rules.map((x) => x.id)]),
    revisions: await db.query('select id, related_product_ids from revisions where id = any($1::uuid[])', [ref.revisions.map((x) => x.id)]),
    faqs: await db.query('select id, product_id from faqs where id = any($1::uuid[])', [ref.faqs.map((x) => x.id)]),
  };
  writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), where: db.where, products, variants, channelLinks: links, references: full }, null, 2));
  console.log(`✔ Đã sao lưu ra ${file}`);

  await db.tx(async (q) => {
    if (vids.length) {
      await q(`update setups set variant_ids = (select coalesce(jsonb_agg(x), '[]'::jsonb) from jsonb_array_elements_text(variant_ids) x where x <> all($1::text[])) where variant_ids ?| $1::text[]`, [vids]);
      await q(`update recommendation_rules set variant_ids = (select coalesce(jsonb_agg(x), '[]'::jsonb) from jsonb_array_elements_text(variant_ids) x where x <> all($1::text[])) where variant_ids ?| $1::text[]`, [vids]);
      await q('delete from channel_links where variant_id = any($1::uuid[])', [vids]);
      await q('delete from variants where id = any($1::uuid[])', [vids]);
    }
    await q(`update revisions set related_product_ids = (select coalesce(jsonb_agg(x), '[]'::jsonb) from jsonb_array_elements_text(related_product_ids) x where x <> all($1::text[])) where related_product_ids ?| $1::text[]`, [pids]);
    await q('update faqs set product_id = null where product_id = any($1::uuid[])', [pids]);
    await q('delete from products where id = any($1::uuid[]) and is_sample = true', [pids]);
    await q("insert into audit_logs (user_id, action, entity_type, entity_id, changes) values (null, 'product.delete_samples_cli', 'product', null, $1)",
      [JSON.stringify({ products: products.map((p) => p.name), variants: vids.length, links: links.length, backup: file.split(/[\\/]/).pop() })]);
  });
  const after = await db.query('select count(*)::int as n from products');
  console.log(`✔ Đã xoá ${products.length} sản phẩm mẫu, ${vids.length} phiên bản, ${links.length} liên kết mua. Còn ${after[0].n} sản phẩm.`);
} finally {
  await db.close();
}
