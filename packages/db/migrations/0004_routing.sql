CREATE TABLE "config_versions" (
	"workspace_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"body" jsonb NOT NULL,
	"kind" text NOT NULL,
	"author" text NOT NULL,
	"published_at" timestamp with time zone NOT NULL,
	"changes" jsonb NOT NULL,
	"note" text,
	CONSTRAINT "config_versions_workspace_id_version_pk" PRIMARY KEY("workspace_id","version")
);
--> statement-breakpoint
CREATE TABLE "connections" (
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"module" text NOT NULL,
	"secrets" text NOT NULL,
	"hints" jsonb NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "connections_workspace_id_name_pk" PRIMARY KEY("workspace_id","name")
);
--> statement-breakpoint
CREATE TABLE "deliveries" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"event_row" bigint NOT NULL,
	"event_id" text NOT NULL,
	"destination" text NOT NULL,
	"path" text NOT NULL,
	"status" text NOT NULL,
	"skip_reason" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_at" timestamp with time zone,
	"first_attempt_at" timestamp with time zone,
	"waiting_for" text,
	"fallback" boolean DEFAULT false NOT NULL,
	"payload" jsonb,
	"response" jsonb,
	"last_error" jsonb,
	"config_version" integer NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "destination_state" (
	"workspace_id" uuid NOT NULL,
	"destination" text NOT NULL,
	"blocked_until" timestamp with time zone,
	CONSTRAINT "destination_state_workspace_id_destination_pk" PRIMARY KEY("workspace_id","destination")
);
--> statement-breakpoint
CREATE TABLE "drafts" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"base_version" integer NOT NULL,
	"body" jsonb NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"event_id" text NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"type" text NOT NULL,
	"name" text,
	"anonymous_id" text,
	"user_id" text,
	"config_version" integer,
	"body" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "config_versions" ADD CONSTRAINT "config_versions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connections" ADD CONSTRAINT "connections_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_event_row_events_id_fk" FOREIGN KEY ("event_row") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "destination_state" ADD CONSTRAINT "destination_state_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drafts" ADD CONSTRAINT "drafts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."sources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "deliveries_one_active" ON "deliveries" USING btree ("workspace_id","event_id","destination","path") WHERE "deliveries"."status" <> 'skipped';--> statement-breakpoint
CREATE INDEX "deliveries_due" ON "deliveries" USING btree ("next_at") WHERE "deliveries"."status" in ('pending', 'retrying') and "deliveries"."path" = 'server';--> statement-breakpoint
CREATE INDEX "deliveries_workspace_id_destination_created_at_index" ON "deliveries" USING btree ("workspace_id","destination","created_at");--> statement-breakpoint
CREATE INDEX "deliveries_event_row_index" ON "deliveries" USING btree ("event_row");--> statement-breakpoint
CREATE UNIQUE INDEX "events_workspace_id_source_id_event_id_index" ON "events" USING btree ("workspace_id","source_id","event_id");--> statement-breakpoint
CREATE INDEX "events_workspace_id_event_id_index" ON "events" USING btree ("workspace_id","event_id");--> statement-breakpoint
CREATE INDEX "events_workspace_id_anonymous_id_index" ON "events" USING btree ("workspace_id","anonymous_id");--> statement-breakpoint
CREATE INDEX "events_workspace_id_user_id_index" ON "events" USING btree ("workspace_id","user_id");--> statement-breakpoint
CREATE INDEX "events_workspace_id_received_at_index" ON "events" USING btree ("workspace_id","received_at");