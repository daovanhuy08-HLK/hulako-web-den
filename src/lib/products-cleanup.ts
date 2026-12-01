// Xoá TẤT CẢ sản phẩm mẫu (is_sample = true) + phiên bản + liên kết mua — để chủ website đăng lại sản phẩm thật.
// Gỡ id đã xoá khỏi góc livestream / luật chọn đèn / bài viết / hỏi đáp (các mục đó GIỮ NGUYÊN). Chạy trong 1 transaction.
// Trả về các dòng đã xoá để nơi gọi ghi sao lưu (audit_logs).
import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb, schema } from "./db";

export async function deleteSampleProductsCore() {
  const db = await getDb();
  const products = await db.select().from(schema.products).where(eq(schema.products.isSample, true));
  if (!products.length) return { products, variants: [], links: [] };
  const pids = products.map((p) => p.id);
  const variants = await db.select().from(schema.variants).where(inArray(schema.variants.productId, pids));
  const vids = variants.map((v) => v.id);
  const links = vids.length ? await db.select().from(schema.channelLinks).where(inArray(schema.channelLinks.variantId, vids)) : [];
  const arr = (ids: string[]) => sql`array[${sql.join(ids.map((v) => sql`${v}`), sql`, `)}]::text[]`;
  const strip = (col: string, ids: string[]) =>
    sql`${sql.raw(col)} = (select coalesce(jsonb_agg(x), '[]'::jsonb) from jsonb_array_elements_text(${sql.raw(col)}) x where x <> all(${arr(ids)}))`;
  await db.transaction(async (tx) => {
    if (vids.length) {
      await tx.execute(sql`update setups set ${strip("variant_ids", vids)} where variant_ids ?| ${arr(vids)}`);
      await tx.execute(sql`update recommendation_rules set ${strip("variant_ids", vids)} where variant_ids ?| ${arr(vids)}`);
      await tx.delete(schema.channelLinks).where(inArray(schema.channelLinks.variantId, vids));
      await tx.delete(schema.variants).where(inArray(schema.variants.id, vids));
    }
    await tx.execute(sql`update revisions set ${strip("related_product_ids", pids)} where related_product_ids ?| ${arr(pids)}`);
    await tx.update(schema.faqs).set({ productId: null }).where(inArray(schema.faqs.productId, pids));
    await tx.delete(schema.products).where(and(inArray(schema.products.id, pids), eq(schema.products.isSample, true)));
  });
  return { products, variants, links };
}
