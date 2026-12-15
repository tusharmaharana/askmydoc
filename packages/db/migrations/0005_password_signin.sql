ALTER TABLE "users" ADD COLUMN "email" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "password_hash" text;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_email_unique" UNIQUE("email");--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_one_sign_in_method" CHECK (("users"."github_id" is null or ("users"."email" is null and "users"."password_hash" is null)) and (("users"."email" is null) = ("users"."password_hash" is null)));