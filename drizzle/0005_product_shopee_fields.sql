ALTER TABLE "products" ADD COLUMN "price" integer;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "price_original" integer;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "rating" real;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "sold_label" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "badge" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "promo" text DEFAULT '' NOT NULL;