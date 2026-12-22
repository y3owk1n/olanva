-- How a session began (packages/auth). A company's own sign-in answers to the company's rules.
ALTER TABLE "auth"."session" ADD COLUMN "via" text;
